import { assert, describe, it } from '@effect/vitest'
import type { ChatInbound } from '@notrecode/chat-bridge/contracts'
import { Effect, Option, Queue, Redacted, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { discordAdapter } from '../src/adapter.ts'
import { fakeChannel, fakeDiscord, testInstance } from './fake-rest.ts'
import { fakeGateway, messageCreate } from './fake-gateway.ts'
import { fakeRelay } from './fake-relay.ts'

const adapterOn = Effect.gen(function* () {
  const gateway = yield* fakeGateway
  const discord = yield* fakeDiscord([], fakeChannel())
  const adapter = yield* discordAdapter({
    token: Redacted.make('test-bot-token'),
    guildId: 'guild-1',
    channelId: 'channel-1',
    instance: testInstance(),
    socket: gateway.socket,
    baseUrl: discord.baseUrl,
  }).pipe(Effect.provide(FetchHttpClient.layer))
  const inbound = yield* Queue.unbounded<ChatInbound>()
  yield* adapter.listen({
    guilds: [],
    places: Effect.succeed([]),
    ready: () => Effect.void,
    message: message => Queue.offer(inbound, message).pipe(Effect.asVoid),
    command: () => Effect.succeed({ _tag: 'Reply', text: '' }),
    press: () => Effect.succeed({ _tag: 'Reply', text: '' }),
  })

  return { gateway, adapter, nextInbound: Queue.take(inbound).pipe(Effect.timeout('4 seconds')) }
})

describe('discord chat adapter', () => {
  it.live('reads the relay’s status: servers holding its socket, places read, events waiting; a refused token names the repair', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const relay = yield* fakeDiscord([
          { status: 200, body: { servers: 1, pending: 2, places: [{ place: 'channel-1' }, { place: 'thread-1' }], schedule: {} } },
          { status: 401, body: { message: 'unauthorized' } },
        ])
        const discord = yield* fakeDiscord([])
        const adapter = yield* discordAdapter({
          token: Redacted.make('test-bot-token'),
          guildId: 'guild-1',
          channelId: 'channel-1',
          instance: testInstance(),
          baseUrl: discord.baseUrl,
          relay: { url: `${relay.baseUrl}/`, token: Redacted.make('relay-token'), socket: (yield* fakeRelay).socket },
        }).pipe(Effect.provide(FetchHttpClient.layer))
        assert.deepStrictEqual(yield* adapter.relay, { url: relay.baseUrl, servers: 1, places: 2, pending: 2, problem: null, hint: null })
        assert.deepInclude(relay.calls[0], { method: 'GET', path: '/relay/status', authorization: 'Bearer relay-token' })
        const refused = yield* adapter.relay
        assert.strictEqual(refused?.servers, 0)
        assert.include(refused?.hint ?? '', 'notre secrets set CHAT_BRIDGE_RELAY_TOKEN')
      }),
    ),
  )

  it.live('a failed read of the bot owner is tried again, so one bad moment never leaves the bridge without its owner', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const discord = yield* fakeDiscord([
          { status: 500, body: { message: 'Internal Server Error' } },
          { status: 200, body: { id: 'app-1', owner: { id: 'owner-1' }, team: null } },
        ])
        const adapter = yield* discordAdapter({
          token: Redacted.make('test-bot-token'),
          guildId: 'guild-1',
          channelId: 'channel-1',
          instance: testInstance(),
          socket: (yield* fakeGateway).socket,
          baseUrl: discord.baseUrl,
        }).pipe(Effect.provide(FetchHttpClient.layer))
        assert.deepStrictEqual(yield* adapter.owners, [], 'Discord failed the first read: nobody is known yet')
        assert.deepStrictEqual(yield* adapter.owners, ['owner-1'], 'the next read asks Discord again')
        assert.deepStrictEqual(yield* adapter.owners, ['owner-1'])
        assert.lengthOf(
          discord.calls.filter(call => call.path === '/oauth2/applications/@me'),
          2,
          'a read that succeeded is kept, not asked again',
        )
      }),
    ),
  )

  it.live('is connecting until Discord says ready, then names its bot and the configured server and channel', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { gateway, adapter, nextInbound } = yield* adapterOn
        assert.strictEqual((yield* adapter.connection).state, 'connecting')
        yield* gateway.hello(60_000)
        yield* gateway.next
        yield* gateway.dispatch({ t: 'READY', s: 1, d: { user: { id: 'bot-1', username: 'notrebot' } } })
        // The message after READY is handled after it, so its arrival proves the ready state was recorded.
        yield* gateway.dispatch({ t: 'MESSAGE_CREATE', s: 2, d: messageCreate({ id: 'm-1', channel: 'thread-1', content: 'hi' }) })
        const message = yield* nextInbound
        assert.deepStrictEqual(message, { id: 'm-1', place: 'thread-1', guild: 'guild-1', authorId: 'discord-owner', authorName: 'owner', text: 'hi' })
        assert.deepInclude(yield* adapter.connection, { state: 'ready', bot: 'notrebot', guild: 'guild-1', channel: 'channel-1', problem: null })
      }),
    ),
  )

  it.live('reports a withheld Message Content intent as refused, with the portal repair', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { gateway, adapter } = yield* adapterOn
        yield* gateway.close(4014)
        const refused = yield* adapter.connectionChanges.pipe(
          Stream.filter(connection => connection.state === 'refused'),
          Stream.runHead,
          Effect.timeout('4 seconds'),
        )
        assert.include(Option.getOrThrow(refused).hint ?? '', 'Message Content Intent')
      }),
    ),
  )
})
