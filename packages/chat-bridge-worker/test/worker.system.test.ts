import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ChatConnection } from '@notrecode/chat-bridge/contracts'
import { discordAdapter } from '@notrecode/chat-discord'
import { RelayEvents, type RelayRequest } from '@notrecode/chat-discord/relay-wire'
import { Clock, Effect, FileSystem, Layer, Option, Path, Queue, Redacted, Schedule, Schema, Stream } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { unstable_startWorker } from 'wrangler'

/**
 * The deployable Worker (`src/worker.ts`, bundled by wrangler from the package's own config shape) in local workerd,
 * against Discord's REST API on a loopback socket: the alarm reads a watched thread's history, the outbox reaches the
 * server by HTTP pull and by the hibernatable socket, and a signed interaction is acknowledged, relayed and answered.
 * The server side is chat-discord's own adapter with `relay` set, as `notre serve` runs it with
 * `chat-bridge.transport: relay`, holding the same single-listener lock as the Gateway listener.
 */

const relayToken = 'relay-test-token'
const botToken = 'bot-test-token'
const applicationId = 'app-1'
const utf8 = new TextEncoder()

interface FakeMessage {
  readonly id: string
  readonly channel_id: string
  readonly type: number
  readonly content: string
  readonly author: { readonly id: string; readonly username: string; readonly bot?: boolean }
}

/**
 * Discord's REST API on a loopback socket: channel history (what the object polls and where the server keeps its lock),
 * posting, editing and deleting the bot's messages, the bot user and application, command registration and the
 * interaction webhooks (queued). Only reads of `thread-1` are counted: those are the object's polls.
 */
const fakeDiscord = Effect.gen(function* () {
  const messages: Array<FakeMessage> = []
  const webhooks = yield* Queue.unbounded<{ readonly method: string; readonly path: string; readonly body: unknown }>()
  const reads = { count: 0, authorized: true }
  const ids = { next: 900_000 }
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, 'http://fixture')
        const body = Option.getOrUndefined(yield* Effect.option(request.json))
        const content = typeof body === 'object' && body !== null && 'content' in body ? String(body.content) : ''
        if (url.pathname === '/users/@me') return HttpServerResponse.jsonUnsafe({ id: 'bot-1', username: 'notre' })
        if (url.pathname === '/oauth2/applications/@me') return HttpServerResponse.jsonUnsafe({ id: applicationId, owner: { id: 'person-1' }, team: null })
        if (url.pathname.startsWith(`/applications/${applicationId}/guilds/`)) return HttpServerResponse.jsonUnsafe([])
        const own = /^\/channels\/([^/]+)\/messages\/([^/]+)$/u.exec(url.pathname)
        if (own !== null) {
          const index = messages.findIndex(message => message.id === own[2])
          const found = messages[index]
          if (found === undefined) return HttpServerResponse.jsonUnsafe({ code: 10008, message: 'Unknown Message' }, { status: 404 })
          if (request.method === 'GET') return HttpServerResponse.jsonUnsafe(found)
          if (request.method === 'DELETE') {
            messages.splice(index, 1)
            return HttpServerResponse.empty({ status: 204 })
          }
          messages[index] = { ...found, content }
          return HttpServerResponse.jsonUnsafe(messages[index])
        }
        const history = /^\/channels\/([^/]+)\/messages$/u.exec(url.pathname)
        if (history !== null && request.method === 'POST') {
          ids.next += 1
          const message = { id: String(ids.next), channel_id: history[1] ?? '', type: 0, content, author: { id: 'bot-1', username: 'notre', bot: true } }
          messages.push(message)
          return HttpServerResponse.jsonUnsafe(message)
        }
        if (history !== null && request.method === 'GET') {
          if (history[1] === 'thread-1') reads.count += 1
          reads.authorized &&= request.headers.authorization === `Bot ${botToken}`
          const after = url.searchParams.get('after')
          const limit = Number(url.searchParams.get('limit') ?? '50')
          const inChannel = messages.filter(message => message.channel_id === history[1])
          const page = (after === null ? inChannel.slice(-limit) : inChannel.filter(message => BigInt(message.id) > BigInt(after)).slice(0, limit)).toReversed()
          return HttpServerResponse.jsonUnsafe(page, { headers: { 'x-ratelimit-remaining': '4', 'x-ratelimit-reset-after': '1.0' } })
        }
        if (url.pathname.startsWith('/webhooks/')) {
          yield* Queue.offer(webhooks, { method: request.method, path: url.pathname, body })
          return HttpServerResponse.jsonUnsafe({ id: 'followup-1' })
        }

        return HttpServerResponse.jsonUnsafe({ message: 'Unknown' }, { status: 404 })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  const post = (message: Omit<FakeMessage, 'type' | 'channel_id'> & { readonly channel?: string }) =>
    messages.push({ id: message.id, channel_id: message.channel ?? 'thread-1', type: 0, content: message.content, author: message.author })
  return { baseUrl, post, webhooks, reads }
})

type DevWorker = Awaited<ReturnType<typeof unstable_startWorker>>

const startWorker = (input: { readonly api: string; readonly publicKey: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-chat-bridge-worker-' })
    const main = yield* path.fromFileUrl(new URL('../src/worker.ts', import.meta.url))
    const config = path.join(directory, 'wrangler.json')
    yield* fs.writeFileString(
      config,
      JSON.stringify({
        name: 'notrecode-chat-bridge-test',
        main,
        compatibility_date: '2026-11-01',
        durable_objects: { bindings: [{ name: 'BRIDGE', class_name: 'ChatBridgeObject' }] },
        migrations: [{ tag: 'v1', new_sqlite_classes: ['ChatBridgeObject'] }],
        // Secrets as plain vars: only in this scratch config, never in the package's wrangler.jsonc.
        vars: {
          DISCORD_BOT_TOKEN: botToken,
          DISCORD_PUBLIC_KEY: input.publicKey,
          DISCORD_APPLICATION_ID: applicationId,
          RELAY_TOKEN: relayToken,
          DISCORD_API_BASE: input.api,
          POLL_ACTIVE_MS: '1000',
        },
      }),
    )
    return yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const worker = await unstable_startWorker({
          config,
          dev: { server: { port: 0 }, inspector: false, persist: path.join(directory, 'state'), logLevel: 'warn', watch: false, generateTypes: false },
        })
        await worker.ready
        return worker
      }),
      worker => Effect.promise(() => worker.dispose()),
    )
  })

const call = (worker: DevWorker, method: string, path: string, options: { readonly body?: string; readonly headers?: Record<string, string> } = {}) =>
  Effect.promise(async () => {
    const response = await worker.fetch(`http://bridge.local${path}`, { method, headers: options.headers ?? {}, body: options.body ?? null })
    return { status: response.status, text: await response.text() }
  })

const relay = (worker: DevWorker, request: RelayRequest) =>
  call(worker, 'POST', '/relay', { body: JSON.stringify(request), headers: { authorization: `Bearer ${relayToken}` } })

const decodeEvents = Schema.decodeUnknownEffect(Schema.fromJsonString(RelayEvents))
const events = (worker: DevWorker) =>
  call(worker, 'GET', '/relay/events?after=0', { headers: { authorization: `Bearer ${relayToken}` } }).pipe(
    Effect.flatMap(answer => decodeEvents(answer.text)),
    Effect.map(decoded => decoded.events),
    Effect.orDie,
  )

/** Waits on the object's own outbox until `until` holds: a signal read through real requests, never a fixed sleep. */
const eventsUntil = (worker: DevWorker, until: (list: ReadonlyArray<(typeof RelayEvents.Type.events)[number]>) => boolean) =>
  events(worker).pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), until }), Effect.timeout('15 seconds'))

const crypto = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const decodeStatus = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ servers: Schema.Int, places: Schema.Array(Schema.Struct({ place: Schema.String })) })),
)
const status = (worker: DevWorker) =>
  call(worker, 'GET', '/relay/status', { headers: { authorization: `Bearer ${relayToken}` } }).pipe(
    Effect.flatMap(answer => decodeStatus(answer.text)),
    Effect.orDie,
  )

/** One NOTREcode server's Discord listener with `transport: relay`, its lock in `lock-1`, handing what it hears to `received`. */
const relayServer = (input: { readonly api: string; readonly relay: string; readonly home: string; readonly socket?: Socket.Socket }) =>
  Effect.gen(function* () {
    const received = yield* Queue.unbounded<string>()
    const adapter = yield* discordAdapter({
      token: Redacted.make(botToken),
      guildId: 'guild-1',
      channelId: 'channel-1',
      lockChannelId: 'lock-1',
      baseUrl: input.api,
      instance: { host: 'test-host', home: input.home, id: `${input.home}-pid` },
      lease: { ttlMs: 10_000, renewMs: 200 },
      relay: { url: input.relay, token: Redacted.make(relayToken), socket: input.socket, pullIntervalMs: 200 },
    }).pipe(Effect.provide(FetchHttpClient.layer))
    yield* adapter.listen({
      guilds: [],
      places: Effect.succeed([{ place: 'thread-1', guild: 'guild-1' }]),
      ready: () => Effect.void,
      message: message => Queue.offer(received, `message:${message.id}:${message.text}`).pipe(Effect.asVoid),
      command: command =>
        command.kind === 'suggest'
          ? Effect.succeed({ _tag: 'Choices' as const, choices: ['opus', 'sol'] })
          : Effect.as(Queue.offer(received, `command:${command.name}:${command.value}`), { _tag: 'Reply' as const, text: 'ok' }),
      press: press => Effect.as(Queue.offer(received, `press:${press.button}:${press.authorId}`), { _tag: 'Update' as const, text: 'settled' }),
    })

    const reaches = (matches: (connection: ChatConnection) => boolean) =>
      adapter.connectionChanges.pipe(Stream.filter(matches), Stream.runHead, Effect.timeout('10 seconds'), Effect.map(Option.getOrThrow))
    return { received, reaches }
  })

describe('chat-bridge Worker in workerd', () => {
  it.live(
    'polls a watched thread, relays people messages and interactions, and answers through Discord',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const signature = yield* Signature.Signature
          const keys = yield* signature.generateKeyPair(Signature.ed25519)
          const publicKey = Hex.encode(yield* Signature.toBytes(keys.publicKey))
          const discord = yield* fakeDiscord
          const worker = yield* startWorker({ api: discord.baseUrl, publicKey })

          // Relay calls need the token; a missing or wrong one learns nothing.
          assert.strictEqual((yield* call(worker, 'GET', '/relay/events')).status, 401)
          assert.strictEqual((yield* call(worker, 'GET', '/relay/events', { headers: { authorization: 'Bearer wrong' } })).status, 401)

          // What the thread held before the bridge watched it is history: the first read only pins the cursor.
          discord.post({ id: '100', content: 'before', author: { id: 'person-1', username: 'ada' } })
          assert.strictEqual((yield* relay(worker, { _tag: 'Watch', bot: 'bot-1', places: [{ place: 'thread-1', guild: 'guild-1' }] })).status, 200)
          yield* Effect.sync(() => discord.reads.count).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: count => count > 0 }),
            Effect.timeout('10 seconds'),
          )
          discord.post({ id: '101', content: 'hello from discord', author: { id: 'person-1', username: 'ada' } })
          discord.post({ id: '102', content: 'bot echo', author: { id: 'bot-1', username: 'notre', bot: true } })
          const polled = yield* eventsUntil(worker, list => list.length > 0)
          assert.strictEqual(polled.length, 1)
          const first = polled[0]
          assert.strictEqual(first?._tag, 'Message')
          if (first?._tag !== 'Message') return
          assert.deepStrictEqual(first.message, {
            id: '101',
            place: 'thread-1',
            guild: 'guild-1',
            authorId: 'person-1',
            authorName: 'ada',
            text: 'hello from discord',
          })
          assert.isTrue(discord.reads.authorized, 'every history read carries the bot token')

          // Acked events are forgotten.
          yield* relay(worker, { _tag: 'Ack', seq: first.seq })
          assert.deepStrictEqual(yield* events(worker), [])

          // Interactions: unsigned refused before the object, signed acknowledged privately and relayed once.
          const body = JSON.stringify({
            id: 'interaction-1',
            type: 2,
            token: 'interaction-token',
            guild_id: 'guild-1',
            channel_id: 'thread-1',
            member: { user: { id: 'person-1' } },
            data: { name: 'model', options: [{ name: 'model', type: 3, value: 'opus' }] },
          })
          const at = String(Math.floor((yield* Clock.currentTimeMillis) / 1_000))
          const signed = Hex.encode(yield* signature.sign(keys.privateKey, utf8.encode(`${at}${body}`)))
          const headers = { 'x-signature-ed25519': signed, 'x-signature-timestamp': at, 'content-type': 'application/json' }
          assert.strictEqual((yield* call(worker, 'POST', '/discord/interactions', { body, headers: { ...headers, 'x-signature-ed25519': '00' } })).status, 401)
          const acked = yield* call(worker, 'POST', '/discord/interactions', { body, headers })
          assert.strictEqual(acked.status, 200)
          assert.deepStrictEqual(JSON.parse(acked.text), { type: 5, data: { flags: 64 } })
          assert.strictEqual(
            (yield* call(worker, 'POST', '/discord/interactions', { body, headers })).status,
            409,
            'a replayed interaction is not queued twice',
          )
          const queued = yield* events(worker)
          assert.deepStrictEqual(
            queued.map(event => event._tag),
            ['Command'],
          )

          // The answer goes back through the object, which alone holds the interaction token.
          yield* relay(worker, { _tag: 'Answer', id: 'interaction-1', text: 'Model set to opus for this thread.' })
          const answered = yield* Queue.take(discord.webhooks).pipe(Effect.timeout('5 seconds'))
          assert.strictEqual(answered.method, 'PATCH')
          assert.strictEqual(answered.path, `/webhooks/${applicationId}/interaction-token/messages/@original`)
          assert.deepStrictEqual(answered.body, { content: 'Model set to opus for this thread.' })

          // An approval button: a signed click is acknowledged as a deferred update and relayed; the server's `Update`
          // rewrites the message the button sits on, its buttons gone.
          const click = JSON.stringify({
            id: 'interaction-2',
            type: 3,
            token: 'click-token',
            guild_id: 'guild-1',
            channel_id: 'thread-1',
            member: { user: { id: 'person-1' } },
            data: { custom_id: 'notre:run:run-1:approve', component_type: 2 },
          })
          const clickSigned = Hex.encode(yield* signature.sign(keys.privateKey, utf8.encode(`${at}${click}`)))
          const clicked = yield* call(worker, 'POST', '/discord/interactions', { body: click, headers: { ...headers, 'x-signature-ed25519': clickSigned } })
          assert.deepStrictEqual(JSON.parse(clicked.text), { type: 6 })
          yield* relay(worker, { _tag: 'Update', id: 'interaction-2', text: '✅ Approved by <@person-1>' })
          const updated = yield* Queue.take(discord.webhooks).pipe(Effect.timeout('5 seconds'))
          assert.strictEqual(updated.path, `/webhooks/${applicationId}/click-token/messages/@original`)
          assert.deepStrictEqual(updated.body, { content: '✅ Approved by <@person-1>', components: [], allowed_mentions: { parse: [] } })

          // notre serve with `transport: relay`: it takes the lock, dials the socket, gets the unacked command, then a message
          // the next alarm reads, pushed live, and acks both after handling them.
          const origin = (yield* Effect.promise(() => worker.url)).toString().replace(/\/$/u, '')
          const holder = yield* relayServer({ api: discord.baseUrl, relay: origin, home: '/scratch/a' })
          assert.strictEqual(yield* Queue.take(holder.received).pipe(Effect.timeout('10 seconds')), 'command:model:opus')
          assert.strictEqual(yield* Queue.take(holder.received).pipe(Effect.timeout('10 seconds')), 'press:notre:run:run-1:approve:person-1')
          discord.post({ id: '103', content: 'live over the socket', author: { id: 'person-2', username: 'grace' } })
          assert.strictEqual(yield* Queue.take(holder.received).pipe(Effect.timeout('10 seconds')), 'message:103:live over the socket')
          yield* eventsUntil(worker, list => list.length === 0)
          assert.strictEqual((yield* status(worker)).servers, 1)

          // A second server on the same bot waits in standby and never opens a second relay socket.
          const second = yield* relayServer({ api: discord.baseUrl, relay: origin, home: '/scratch/b' })
          const waiting = yield* second.reaches(connection => connection.state === 'standby')
          assert.include(waiting.problem ?? '', '(/scratch/a)')
          assert.strictEqual((yield* status(worker)).servers, 1)
        }).pipe(Effect.provide(Layer.mergeAll(crypto, NodeServices.layer))),
      ),
    // workerd boots through wrangler (a few seconds) and the alarm runs on real time at the 1 s active rate.
    60_000,
  )

  it.live(
    'falls back to HTTP pulls when the relay socket cannot get through, and still acks after handling',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const discord = yield* fakeDiscord
          const worker = yield* startWorker({ api: discord.baseUrl, publicKey: '00'.repeat(32) })
          const origin = (yield* Effect.promise(() => worker.url)).toString().replace(/\/$/u, '')
          // Port 9 (discard) refuses the connection: the socket never opens, as behind a proxy that drops WebSockets.
          const blocked = yield* Socket.makeWebSocket('ws://127.0.0.1:9/relay/socket').pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
          const server = yield* relayServer({ api: discord.baseUrl, relay: origin, home: '/scratch/a', socket: blocked })
          const ready = yield* server.reaches(connection => connection.state === 'ready')
          assert.strictEqual(ready.bot, 'notre')
          assert.deepStrictEqual(
            (yield* status(worker)).places.map(each => each.place).toSorted(),
            ['channel-1', 'thread-1'],
            'the watch list went by POST /relay',
          )
          yield* Effect.sync(() => discord.reads.count).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: count => count > 0 }),
            Effect.timeout('10 seconds'),
          )
          discord.post({ id: '201', content: 'pulled over http', author: { id: 'person-1', username: 'ada' } })
          assert.strictEqual(yield* Queue.take(server.received).pipe(Effect.timeout('10 seconds')), 'message:201:pulled over http')
          yield* eventsUntil(worker, list => list.length === 0)
          assert.strictEqual((yield* status(worker)).servers, 0)
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    60_000,
  )
})
