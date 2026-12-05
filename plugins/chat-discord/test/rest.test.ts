import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { fakeDiscord } from './fake-rest.ts'

describe('discord rest', () => {
  it.live('opens a public week-long thread in the channel, then posts into it with every mention disabled', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest, calls } = yield* fakeDiscord([{ status: 201, body: { id: 'thread-1' } }])
        const thread = yield* rest.startThread({ channelId: 'channel-1', name: 'Fix the parser' })
        assert.strictEqual(thread.id, 'thread-1')
        yield* rest.send({ channelId: thread.id, content: '@everyone look' })
        assert.deepStrictEqual(calls[0], {
          method: 'POST',
          path: '/channels/channel-1/threads',
          authorization: 'Bot test-bot-token',
          body: { name: 'Fix the parser', type: 11, auto_archive_duration: 10_080 },
        })
        assert.deepStrictEqual(calls[1]?.body, { content: '@everyone look', allowed_mentions: { parse: [] } })
        assert.strictEqual(calls[1]?.path, '/channels/thread-1/messages')
      }),
    ),
  )

  it.live('waits out a 429 for Discord’s retry_after, then delivers once', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest, calls } = yield* fakeDiscord([{ status: 429, body: { retry_after: 0.01, global: false, message: 'You are being rate limited.' } }])
        const sent = yield* rest.send({ channelId: 'thread-1', content: 'hi' })
        assert.strictEqual(sent.id, 'id-2')
        assert.strictEqual(calls.length, 2)
      }),
    ),
  )

  it.live('cuts a message to Discord’s 2,000 characters instead of failing it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest, calls } = yield* fakeDiscord([])
        yield* rest.send({ channelId: 'thread-1', content: 'x'.repeat(2_500) })
        const body = Schema.decodeUnknownSync(Schema.Struct({ content: Schema.String }))(calls[0]?.body)
        assert.strictEqual(body.content.length, 2_000)
      }),
    ),
  )

  it.live('refuses a missing permission with the invite-and-grant repair, never the token', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest } = yield* fakeDiscord([{ status: 403, body: { code: 50_001, message: 'Missing Access' } }])
        const error = yield* Effect.flip(rest.send({ channelId: 'channel-1', content: 'hi' }))
        assert.strictEqual(error._tag, 'DiscordRequestFailed')
        assert.include(error.message, '403 (code 50001, Missing Access)')
        assert.include(error.hint, 'Invite the bot')
        assert.notInclude(`${error.message} ${error.hint}`, 'test-bot-token')
      }),
    ),
  )

  it.live('reads who owns the bot: the application owner, or every member of its team', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const solo = yield* fakeDiscord([{ status: 200, body: { id: 'app-1', owner: { id: 'owner-1' }, team: null } }])
        assert.deepStrictEqual(yield* solo.rest.applicationOwners, ['owner-1'])
        assert.strictEqual(solo.calls[0]?.path, '/oauth2/applications/@me')
        const team = yield* fakeDiscord([
          { status: 200, body: { id: 'app-1', owner: { id: 'team-user' }, team: { members: [{ user: { id: 'member-1' } }, { user: { id: 'member-2' } }] } } },
        ])
        assert.deepStrictEqual(yield* team.rest.applicationOwners, ['member-1', 'member-2'])
      }),
    ),
  )

  it.live('starts a thread from a top-level message, which makes that message its first line', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest, calls } = yield* fakeDiscord([{ status: 201, body: { id: 'thread-9' } }])
        const thread = yield* rest.startThread({ channelId: 'channel-1', name: 'Fix the flaky test', fromMessage: 'message-9' })
        assert.strictEqual(thread.id, 'thread-9')
        assert.strictEqual(calls[0]?.path, '/channels/channel-1/messages/message-9/threads')
        assert.deepStrictEqual(calls[0]?.body, { name: 'Fix the flaky test', auto_archive_duration: 10_080 })
      }),
    ),
  )
})
