import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Layer, Schema, type Scope } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { ChatApproval, ChatInteractions, InteractionReply, SlashCall } from '../src/interactions.ts'
import { ChatRefusal, handleInteraction, interactionsPath, replyResponse } from '../src/interactions.ts'

/** The bot installation these interactions arrive for, and the application whose public key signs them. */
const applicationId = 'app-1'
const installation = 'discord-main'
const timestamp = '1700000000'
const utf8 = new TextEncoder()

/**
 * Real timers and real sockets: `it.effect` runs on the TestClock, which never lets a follow-up fetch finish.
 */
const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

/** The two WebCrypto services the route needs; Ed25519 verification is real, never a recorded answer. */
const crypto = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

/** The route's whole platform: Ed25519 verification, and the client its follow-ups leave through. */
const platform = Layer.mergeAll(crypto, FetchHttpClient.layer)

/** Discord's handshake: an Ed25519 signature over the header's timestamp concatenated with the raw body. */
const sign = (privateKey: Signature.PrivateKey, body: string, at = timestamp) =>
  Effect.gen(function* () {
    const signature = yield* Signature.Signature
    const signed = yield* signature.sign(privateKey, utf8.encode(`${at}${body}`))

    return { signature: Hex.encode(signed), timestamp: at, body }
  })

/**
 * The chat-bridge seam, recorded: what each slash command was asked, which approval was decided, and the approvals
 * that are still waiting. A refusal is a real `ChatRefusal` value, so the route's hint comes from the seam it posts.
 */
const chatFixture = (input: {
  readonly approvals?: ReadonlyArray<ChatApproval>
  readonly answer?: string
  readonly refuse?: { readonly message: string; readonly hint: string }
}) => {
  const commands: Array<SlashCall> = []
  const decisions: Array<{ readonly approvalId: string; readonly actor: string; readonly decision: 'allow' | 'deny' }> = []
  const approvals = new Map((input.approvals ?? []).map(approval => [approval.id, approval]))
  const chat: ChatInteractions = {
    command: call => {
      commands.push(call)
      const refuse = input.refuse
      return refuse === undefined
        ? Effect.succeed(input.answer ?? 'nothing is running on this installation')
        : Effect.fail(new ChatRefusal({ message: refuse.message, hint: refuse.hint }))
    },
    approval: id => Effect.succeed(approvals.get(id)),
    decide: decision =>
      Effect.sync(() => {
        decisions.push(decision)
        const waiting = approvals.get(decision.approvalId)
        if (waiting !== undefined) approvals.set(waiting.id, { ...waiting, status: 'decided' })
      }),
  }
  return { chat, commands, decisions, approvals }
}

/**
 * The Discord API the follow-ups go to, on a real loopback socket: it records every webhook call and releases the test
 * the moment one arrives, so a test waits on the delivery instead of on a clock. Each answer closes its connection,
 * because a kept-alive socket makes the fixture's shutdown wait seconds it does not need.
 */
const followUpSite = Effect.gen(function* () {
  const calls: Array<{ readonly method: string; readonly path: string; readonly body: unknown }> = []
  const delivered = yield* Deferred.make<void>()
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        calls.push({ method: request.method, path: new URL(request.url, 'http://fixture').pathname, body: yield* request.json })
        yield* Deferred.succeed(delivered, undefined)

        return HttpServerResponse.setHeader(HttpServerResponse.jsonUnsafe({ id: '@original' }), 'connection', 'close')
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, calls, delivered }
})

/** One `/notre <subcommand>` invocation as Discord sends it: the group name, the subcommand, and the prompt it carries. */
const commandBody = (input: { readonly subcommand: string; readonly prompt?: string; readonly actor?: string }) =>
  JSON.stringify({
    id: 'interaction-1',
    application_id: applicationId,
    type: 2,
    token: 'token-1',
    guild_id: 'guild-1',
    channel_id: 'channel-1',
    member: { user: { id: input.actor ?? 'discord-alice' } },
    data: {
      name: 'notre',
      options: [{ name: input.subcommand, type: 1, options: input.prompt === undefined ? [] : [{ name: 'prompt', type: 3, value: input.prompt }] }],
    },
  })

/** One button click: `custom_id` carries the approval id, and the actor is whoever clicked. */
const buttonBody = (input: { readonly customId: string; readonly actor: string }) =>
  JSON.stringify({
    id: 'interaction-2',
    application_id: applicationId,
    type: 3,
    token: 'token-2',
    guild_id: 'guild-1',
    channel_id: 'channel-1',
    message: { id: 'message-1' },
    member: { user: { id: input.actor } },
    data: { custom_id: input.customId, component_type: 2 },
  })

/** The deferred answer arrives as a webhook edit of the placeholder the acknowledgement created. */
const webhookPath = `/webhooks/${applicationId}/token-1/messages/@original`

/** A reply as Discord parses it: decoded, so a test never reads a body by hand. */
const Reply = Schema.Struct({
  type: Schema.Int,
  data: Schema.optionalKey(Schema.Struct({ content: Schema.optionalKey(Schema.String), flags: Schema.optionalKey(Schema.Int) })),
})
const replyOf = (reply: InteractionReply) => Schema.decodeUnknownSync(Schema.fromJsonString(Reply))(reply.body)

/** The text a reply shows its clicker, which is where a refusal says why and what to do next. */
const textOf = (reply: InteractionReply): string => replyOf(reply).data?.content ?? ''

describe('discord interactions route', () => {
  live('a signature that does not verify is refused with 401 and no command runs', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const chat = chatFixture({})
      const options = { publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))), applicationId, installation, chat: chat.chat }
      const body = commandBody({ subcommand: 'ask', prompt: 'what runs elsewhere?' })
      const good = yield* sign(privateKey, body)

      const tampered = yield* handleInteraction(options, { ...good, body: commandBody({ subcommand: 'ask', prompt: 'what runs elsewhere' }) })
      assert.strictEqual(tampered.status, 401)
      assert.strictEqual(tampered.body, 'invalid request signature')

      const missing = yield* handleInteraction(options, { body })
      assert.strictEqual(missing.status, 401, 'no signature header is not a verified request')

      const otherKey = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const forged = yield* sign(otherKey.privateKey, body)
      assert.strictEqual((yield* handleInteraction(options, forged)).status, 401, 'another key signs nobody in')

      const stale = yield* sign(privateKey, '{"type":1}', timestamp)
      assert.strictEqual((yield* handleInteraction(options, { ...stale, body: '{ "type":1}' })).status, 401, 'the signature covers the body it arrived with')
      assert.deepStrictEqual(chat.commands, [], 'an unsigned request never reaches a command')
    }).pipe(Effect.provide(platform)),
  )

  live('a button from anyone but the requester is refused privately and the approval stays pending', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const site = yield* followUpSite
      const chat = chatFixture({ approvals: [{ id: 'approval-1', requester: 'discord-alice', status: 'pending' }] })
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        apiBaseUrl: site.baseUrl,
        chat: chat.chat,
      }

      const reply = yield* handleInteraction(options, yield* sign(privateKey, buttonBody({ customId: 'approval-1:allow', actor: 'discord-mallory' })))
      assert.strictEqual(reply.status, 200)
      assert.strictEqual(replyOf(reply).type, 4)
      assert.strictEqual(replyOf(reply).data?.flags, 64, 'only the clicker reads this')
      assert.include(textOf(reply), 'Only discord-alice, who asked for this run, can answer it.')
      assert.deepStrictEqual(chat.decisions, [], 'a refusal decides nothing')
      assert.strictEqual(chat.approvals.get('approval-1')?.status, 'pending', 'the run is still waiting')
      assert.deepStrictEqual(site.calls, [], 'nobody else sees even that the button was pressed')

      const decided = yield* handleInteraction(options, yield* sign(privateKey, buttonBody({ customId: 'approval-1:deny', actor: 'discord-alice' })))
      assert.strictEqual(replyOf(decided).type, 6, 'the requester acknowledges, then the message is edited')
      yield* Deferred.await(site.delivered)
      assert.deepStrictEqual(chat.decisions, [{ approvalId: 'approval-1', actor: 'discord-alice', decision: 'deny' }])
      const [edit] = site.calls
      assert.strictEqual(edit?.method, 'PATCH')
      assert.strictEqual(edit?.path, `/webhooks/${applicationId}/token-2/messages/@original`)
      assert.deepStrictEqual(edit?.body, { content: 'Denied.' })
    }).pipe(Effect.provide(platform)),
  )

  live('a decided approval answers the replay instead of deciding twice', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const chat = chatFixture({ approvals: [{ id: 'approval-1', requester: 'discord-alice', status: 'decided' }] })
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        chat: chat.chat,
      }
      const reply = yield* handleInteraction(options, yield* sign(privateKey, buttonBody({ customId: 'approval-1:allow', actor: 'discord-alice' })))
      assert.strictEqual(replyOf(reply).type, 4)
      assert.include(textOf(reply), 'no longer waiting')
      assert.deepStrictEqual(chat.decisions, [])
    }).pipe(Effect.provide(platform)),
  )

  live('an unknown approval id is refused privately without deciding anything', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const chat = chatFixture({})
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        chat: chat.chat,
      }
      const reply = yield* handleInteraction(options, yield* sign(privateKey, buttonBody({ customId: 'approval-missing:allow', actor: 'discord-alice' })))
      assert.strictEqual(replyOf(reply).type, 4)
      assert.include(textOf(reply), 'no longer waiting')
      assert.deepStrictEqual(chat.decisions, [])
    }).pipe(Effect.provide(platform)),
  )

  live('the endpoint check answers pong, which is how Discord verifies a URL', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const chat = chatFixture({})
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        chat: chat.chat,
      }
      const reply = yield* handleInteraction(options, yield* sign(privateKey, JSON.stringify({ id: 'i0', application_id: applicationId, type: 1 })))
      assert.strictEqual(replyOf(reply).type, 1)
      assert.deepStrictEqual(chat.commands, [])
    }).pipe(Effect.provide(platform)),
  )

  live('`/notre ask` defers inside the three seconds and answers as one follow-up in that thread', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const site = yield* followUpSite
      const chat = chatFixture({ answer: 'one run on the Linux box, one on this Mac' })
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        apiBaseUrl: site.baseUrl,
        chat: chat.chat,
      }
      const reply = yield* handleInteraction(options, yield* sign(privateKey, commandBody({ subcommand: 'ask', prompt: 'what runs elsewhere?' })))
      assert.strictEqual(replyOf(reply).type, 5, 'acknowledged before any work, so Discord never times out')
      assert.isUndefined(replyOf(reply).data, 'the ask is answered in the thread, not privately')

      yield* Deferred.await(site.delivered)
      assert.deepStrictEqual(chat.commands, [
        { command: 'ask', actor: 'discord-alice', text: 'what runs elsewhere?', place: { installation, guild: 'guild-1', channel: 'channel-1' } },
      ])
      const [followUp] = site.calls
      assert.strictEqual(followUp?.method, 'PATCH')
      assert.strictEqual(followUp?.path, webhookPath)
      assert.deepStrictEqual(followUp?.body, { content: 'one run on the Linux box, one on this Mac' })
    }).pipe(Effect.provide(platform)),
  )

  live('`/notre status` defers privately, so its answer is only the asker’s', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const site = yield* followUpSite
      const chat = chatFixture({ answer: '2 bindings, 1 paused' })
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        apiBaseUrl: site.baseUrl,
        chat: chat.chat,
      }
      const reply = yield* handleInteraction(options, yield* sign(privateKey, commandBody({ subcommand: 'status' })))
      assert.strictEqual(replyOf(reply).type, 5)
      assert.strictEqual(replyOf(reply).data?.flags, 64)

      yield* Deferred.await(site.delivered)
      assert.deepStrictEqual(chat.commands, [{ command: 'status', actor: 'discord-alice', place: { installation, guild: 'guild-1', channel: 'channel-1' } }])
      assert.deepStrictEqual(site.calls[0]?.body, { content: '2 bindings, 1 paused', flags: 64 })
    }).pipe(Effect.provide(platform)),
  )

  live('a refusal keeps its recovery hint and the command list names every command', () =>
    Effect.gen(function* () {
      const { privateKey } = yield* Signature.Signature.pipe(Effect.flatMap(signature => signature.generateKeyPair(Signature.ed25519)))
      const site = yield* followUpSite
      const chat = chatFixture({ refuse: { message: 'No binding is this thread', hint: 'Run `notre chat bindings` on the installation' } })
      const options = {
        publicKey: Hex.encode(yield* Signature.toBytes(yield* publicKeyOf(privateKey))),
        applicationId,
        installation,
        apiBaseUrl: site.baseUrl,
        chat: chat.chat,
      }
      yield* handleInteraction(options, yield* sign(privateKey, commandBody({ subcommand: 'subscribe' })))
      yield* Deferred.await(site.delivered)
      assert.deepStrictEqual(site.calls[0]?.body, {
        content: 'No binding is this thread\nRun `notre chat bindings` on the installation',
        flags: 64,
      })

      const unknown = yield* handleInteraction(options, yield* sign(privateKey, commandBody({ subcommand: 'dance' })))
      assert.strictEqual(replyOf(unknown).type, 4)
      assert.include(textOf(unknown), '/notre ask, /notre subscribe, /notre unsubscribe, /notre status, /notre link')
      assert.deepStrictEqual(chat.commands, [{ command: 'subscribe', actor: 'discord-alice', place: { installation, guild: 'guild-1', channel: 'channel-1' } }])
    }).pipe(Effect.provide(platform)),
  )

  it.effect('the route path and the reply mapping are what the server mounts', () =>
    Effect.sync(() => {
      assert.strictEqual(interactionsPath, '/chat/discord/interactions')
      assert.strictEqual(replyResponse({ status: 401, contentType: 'text/plain', body: 'invalid request signature' }).status, 401)
      assert.strictEqual(replyResponse({ status: 200, contentType: 'application/json', body: '{"type":1}' }).status, 200)
    }),
  )
})

/** The public key of a generated pair, as the hex Discord shows in the developer portal. */
const publicKeyOf = (privateKey: Signature.PrivateKey) => Signature.Signature.pipe(Effect.flatMap(signature => signature.publicKeyOf(privateKey)))
