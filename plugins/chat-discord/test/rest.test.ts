import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Redacted } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeDiscordRest } from '../src/rest.ts'

interface Call {
  readonly method: string
  readonly path: string
  readonly authorization: string | undefined
  readonly body: unknown
}

/**
 * Discord's REST API on a loopback socket: it records each call and answers from a script (a status and a body per call,
 * then 200 with a fresh id). Nothing leaves the machine.
 */
const fakeDiscord = (script: ReadonlyArray<{ readonly status: number; readonly body: object }>) =>
  Effect.gen(function* () {
    const calls: Array<Call> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          calls.push({
            method: request.method,
            path: new URL(request.url, 'http://fixture').pathname,
            authorization: request.headers.authorization,
            body: yield* request.json,
          })
          const answer = script[calls.length - 1] ?? { status: 200, body: { id: `id-${calls.length}` } }
          return HttpServerResponse.setHeader(HttpServerResponse.jsonUnsafe(answer.body, { status: answer.status }), 'connection', 'close')
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    const rest = yield* makeDiscordRest({ token: Redacted.make('test-bot-token'), baseUrl }).pipe(Effect.provide(FetchHttpClient.layer))
    return { rest, calls }
  })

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
        const body = calls[0]?.body
        assert.isTrue(typeof body === 'object' && body !== null && 'content' in body && typeof body.content === 'string' && body.content.length === 2_000)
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
})
