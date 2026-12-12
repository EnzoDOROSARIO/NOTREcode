import { assert, describe, it } from '@effect/vitest'
import type { ChatInbound } from '@notrecode/chat-bridge/contracts'
import { Effect, Queue, Redacted } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { discordAdapter } from '../src/adapter.ts'
import { fakeGateway, messageCreate } from './fake-gateway.ts'
import { fakeChannel, fakeDiscord, testInstance } from './fake-rest.ts'

describe('discord mirrors in several servers', () => {
  it.live('listens in every server a mirror lives in, registers the commands there, and drops the rest', () =>
    Effect.scoped(
      Effect.gen(function* () {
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
          guilds: ['guild-9'],
          places: Effect.succeed([]),
          ready: () => Effect.void,
          message: message => Queue.offer(inbound, message).pipe(Effect.asVoid),
          command: () => Effect.succeed({ _tag: 'Reply', text: '' }),
          press: () => Effect.succeed({ _tag: 'Reply', text: '' }),
        })
        yield* gateway.hello(60_000)
        yield* gateway.next
        yield* gateway.dispatch({ t: 'READY', s: 1, d: { user: { id: 'bot-1', username: 'notrebot' }, application: { id: 'app-1' } } })
        const registered = [(yield* discord.nextCall).path, (yield* discord.nextCall).path].sort()
        assert.deepStrictEqual(registered, ['/applications/app-1/guilds/guild-1/commands', '/applications/app-1/guilds/guild-9/commands'])
        yield* gateway.dispatch({ t: 'MESSAGE_CREATE', s: 2, d: messageCreate({ id: 'm-x', channel: 't-x', guild: 'guild-x', content: 'elsewhere' }) })
        yield* gateway.dispatch({
          t: 'MESSAGE_CREATE',
          s: 3,
          d: messageCreate({ id: 'm-9', channel: 't-9', guild: 'guild-9', content: 'from the second server' }),
        })
        const first = yield* Queue.take(inbound).pipe(Effect.timeout('4 seconds'))
        assert.strictEqual(first.id, 'm-9', 'a server no mirror lives in is dropped')

        discord.respondNext({ status: 201, body: { id: 'thread-3' } })
        const opened = yield* adapter.openThread({ name: 'Third', channel: 'channel-3', guild: 'guild-3' })
        assert.deepStrictEqual(opened, { place: 'thread-3', channel: 'channel-3', guild: 'guild-3', url: 'https://discord.com/channels/guild-3/thread-3' })
        assert.strictEqual((yield* discord.nextCall).path, '/channels/channel-3/threads')
        assert.strictEqual((yield* discord.nextCall).path, '/applications/app-1/guilds/guild-3/commands', 'a new server gets the commands')

        yield* adapter.admitGuild('guild-5')
        assert.strictEqual((yield* discord.nextCall).path, '/applications/app-1/guilds/guild-5/commands', 'a server a channel was added in is listened to')
        yield* gateway.dispatch({ t: 'MESSAGE_CREATE', s: 4, d: messageCreate({ id: 'm-5', channel: 'c-5', guild: 'guild-5', content: 'added channel' }) })
        assert.strictEqual((yield* Queue.take(inbound).pipe(Effect.timeout('4 seconds'))).id, 'm-5')
      }),
    ),
  )
})
