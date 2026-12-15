import { assert, describe, it } from '@effect/vitest'
import type { ChatConnection } from '@notrecode/chat-bridge/contracts'
import { Effect, Exit, Option, Redacted, Scope, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { discordAdapter } from '../src/adapter.ts'
import { fakeGateway } from './fake-gateway.ts'
import { fakeBotId, type FakeChannel, fakeChannel, fakeDiscord, testInstance } from './fake-rest.ts'

/**
 * Two NOTREcode servers on one bot token: Discord sends both every message, so both answered the owner (2026-12-05, a
 * crashed helper's scratch server). One Discord channel is shared by both servers here, as the real one is.
 */
const lease = { ttlMs: 10_000, renewMs: 50 }

const server = (options: { readonly channel: FakeChannel; readonly home: string; readonly scope: Scope.Scope; readonly lockChannelId?: string }) =>
  Effect.gen(function* () {
    const gateway = yield* fakeGateway
    const discord = yield* fakeDiscord([], options.channel)
    const adapter = yield* discordAdapter({
      token: Redacted.make('test-bot-token'),
      guildId: 'guild-1',
      channelId: 'channel-1',
      lockChannelId: options.lockChannelId,
      socket: gateway.socket,
      baseUrl: discord.baseUrl,
      instance: testInstance(options.home),
      lease,
    }).pipe(Effect.provide(FetchHttpClient.layer))
    yield* adapter
      .listen({
        guilds: [],
        places: Effect.succeed([]),
        ready: () => Effect.void,
        message: () => Effect.void,
        command: () => Effect.succeed({ _tag: 'Reply', text: '' }),
        press: () => Effect.succeed({ _tag: 'Reply', text: '' }),
      })
      .pipe(Scope.provide(options.scope))

    /** The first connection state that matches, bounded so a state that never comes fails instead of hanging. */
    const reaches = (matches: (connection: ChatConnection) => boolean) =>
      adapter.connectionChanges.pipe(Stream.filter(matches), Stream.runHead, Effect.timeout('4 seconds'), Effect.map(Option.getOrThrow))
    /** This server identified on the Gateway: it listens. */
    const listens = Effect.gen(function* () {
      yield* gateway.hello(60_000)
      const identify = yield* gateway.next
      assert.strictEqual(identify.op, 2)
    })
    return { adapter, reaches, listens }
  }).pipe(Effect.provideService(Scope.Scope, options.scope))

const locksIn = (channel: FakeChannel) => channel.messages.filter(message => message.content.startsWith('🔒 notrecode chat-bridge lock'))
const noticesIn = (channel: FakeChannel) => channel.messages.filter(message => message.content.startsWith('🔒 The notrecode chat-bridge now listens'))

describe('one listener per bot', () => {
  it.live('a second server on the same bot waits in standby, names the holder and how to take over', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const channel = fakeChannel()
        const first = yield* server({ channel, home: '/scratch/a', scope: yield* Effect.scope })
        yield* first.listens
        const second = yield* server({ channel, home: '/scratch/b', scope: yield* Effect.scope })
        const waiting = yield* second.reaches(connection => connection.state === 'standby')
        assert.include(waiting.problem ?? '', 'test-host (/scratch/a)')
        assert.include(waiting.hint ?? '', 'notre chat-bridge takeover')
        assert.strictEqual(locksIn(channel).length, 1)
        const lock = locksIn(channel)[0]
        assert.include(lock?.content ?? '', 'held by test-host (/scratch/a)')
        assert.match(lock?.content ?? '', /until <t:\d+:T>$/mu, 'a person reads the lease end in their own clock, never an epoch')
        assert.isTrue(lock?.pinned, 'the lock is pinned, so it is found however far the channel scrolls')
        assert.deepStrictEqual(noticesIn(channel), [], 'taking a free bot posts nothing besides the lock')
      }),
    ),
  )

  it.live('a standby server finds the pinned lock after the channel scrolled past it, and posts nothing', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const channel = fakeChannel()
        const first = yield* server({ channel, home: '/scratch/a', scope: yield* Effect.scope })
        yield* first.listens
        for (let index = 0; index < 150; index++) channel.messages.push({ id: String(2_000_000 + index), author: { id: 'person-1' }, content: `chat ${index}` })
        const posted = channel.messages.length
        const second = yield* server({ channel, home: '/scratch/b', scope: yield* Effect.scope })
        const waiting = yield* second.reaches(connection => connection.state === 'standby')
        assert.include(waiting.problem ?? '', 'test-host (/scratch/a)')
        assert.strictEqual(channel.messages.length, posted, 'no second lock and no notice')
      }),
    ),
  )

  it.live('a takeover moves the listener: the new server listens, the old one stops and waits', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const channel = fakeChannel()
        const first = yield* server({ channel, home: '/scratch/a', scope: yield* Effect.scope })
        yield* first.listens
        const second = yield* server({ channel, home: '/scratch/b', scope: yield* Effect.scope })
        yield* second.reaches(connection => connection.state === 'standby')
        const taken = yield* second.adapter.takeover
        assert.strictEqual(taken.previous, 'test-host (/scratch/a)')
        yield* second.listens
        const stopped = yield* first.reaches(connection => connection.state === 'standby')
        assert.include(stopped.problem ?? '', 'test-host (/scratch/b)')
        assert.strictEqual(locksIn(channel).length, 1, 'the same pinned lock now names the new holder')
        assert.include(locksIn(channel)[0]?.content ?? '', 'held by test-host (/scratch/b)')
        assert.deepStrictEqual(
          noticesIn(channel).map(message => message.content),
          ['🔒 The notrecode chat-bridge now listens from test-host (/scratch/b), not test-host (/scratch/a).'],
          'a holder change is the one thing that posts',
        )
      }),
    ),
  )

  it.live('a crashed holder’s expired lease frees the bot; a clean stop and a restart reuse the same lock message', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const channel = fakeChannel()
        channel.messages.push({
          id: '1000000',
          author: { id: fakeBotId },
          content: '🔒 notrecode chat-bridge lock · held by other-host (/scratch/crashed) · instance 9 · until <t:1:T>',
        })
        const scope = yield* Scope.make()
        const survivor = yield* server({ channel, home: '/scratch/a', scope })
        yield* survivor.listens
        assert.include(locksIn(channel)[0]?.content ?? '', 'held by test-host (/scratch/a)')
        assert.strictEqual(noticesIn(channel).length, 1, 'the holder changed: one notice')
        const posted = channel.messages.length
        yield* Scope.close(scope, Exit.void)
        assert.strictEqual(locksIn(channel).length, 1, 'a clean stop ends the lease in place, it does not delete the lock')
        const restarted = yield* server({ channel, home: '/scratch/a', scope: yield* Effect.scope })
        yield* restarted.listens
        assert.strictEqual(channel.messages.length, posted, 'a restart of the same server posts nothing')
      }),
    ),
  )

  it.live('keeps the lock in chat-bridge.lockChannel when one is set, and leaves the mirror channel alone', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const quiet = { id: 'channel-lock', messages: [] }
        const first = yield* server({ channel: quiet, home: '/scratch/a', scope: yield* Effect.scope, lockChannelId: 'channel-lock' })
        yield* first.listens
        assert.include(locksIn(quiet)[0]?.content ?? '', 'held by test-host (/scratch/a)')
        const second = yield* server({ channel: quiet, home: '/scratch/b', scope: yield* Effect.scope, lockChannelId: 'channel-lock' })
        const waiting = yield* second.reaches(connection => connection.state === 'standby')
        assert.include(waiting.problem ?? '', 'test-host (/scratch/a)')
        assert.strictEqual(locksIn(quiet).length, 1)
      }),
    ),
  )
})
