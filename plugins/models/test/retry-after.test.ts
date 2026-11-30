import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Deferred, Effect, Fiber, Layer, Ref } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { TestClock } from 'effect/testing'
import { anthropicProvider } from '../src/anthropic.ts'
import { ask, collect, modelsKernelWith, textOf } from './harness.ts'

/** A key for the anthropic account below: the test server never checks it. */
const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ ANTHROPIC_TEST_KEY: 'sk-ant-test-0123456789abcdef' }))

const event = (type: string, data: Readonly<Record<string, unknown>>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

/** One streamed Messages API answer: a single text block reading `cached`. */
const answer = [
  event('message_start', {
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }),
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'cached' } }),
  event('content_block_stop', { index: 0 }),
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }),
  event('message_stop', {}),
].join('')

/**
 * A real provider server: the first `limited` requests answer 429 with the `retry-after` it was given, every later one
 * the streamed answer, and it counts the requests so a test can say how many attempts the caller made.
 */
const rateLimited = (limited: number, retryAfter: string) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0)
    const first = yield* Deferred.make<void>()
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          yield* HttpServerRequest.HttpServerRequest
          const call = yield* Ref.updateAndGet(calls, seen => seen + 1)
          if (call === 1) yield* Deferred.succeed(first, void 0)
          if (call <= limited)
            return yield* HttpServerResponse.json(
              { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } },
              { status: 429, headers: { 'retry-after': retryAfter } },
            )
          return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    return { baseUrl, calls, first }
  })

/** The kernel with the retry wrapper at its default settings, over the account that points at the test server. */
const kernelOn = (baseUrl: string) =>
  modelsKernelWith([anthropicProvider()], { accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl }] })

/**
 * Advances virtual time 100 ms a step until `settled` holds, and returns the virtual milliseconds it took. A retry
 * sleeps, so the assertion measures the wait instead of reading a real clock: no fixed sleep anywhere.
 */
const advanceUntil = (settled: Effect.Effect<boolean>, limit: number) =>
  Effect.gen(function* () {
    let steps = 0
    while (!(yield* settled)) {
      if (steps >= limit) return yield* Effect.die(`the call did not settle within ${limit * 100} ms of virtual time`)
      yield* TestClock.adjust('100 millis')
      steps += 1
    }
    return steps * 100
  })

describe('backing off on a provider rate limit', () => {
  it.effect('a 429 waits the retry-after the provider asked once, then answers', () =>
    Effect.gen(function* () {
      const server = yield* rateLimited(1, '2')
      const kernel = yield* kernelOn(server.baseUrl)
      const call = yield* Effect.forkChild(collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi')))
      yield* Deferred.await(server.first)
      const waited = yield* advanceUntil(
        Effect.map(Ref.get(server.calls), seen => seen >= 2),
        60,
      )
      assert.isAtLeast(waited, 2_000, 'the second request waited the retry-after the provider sent')
      assert.strictEqual(textOf(yield* Fiber.join(call)), 'cached')
      assert.strictEqual(yield* Ref.get(server.calls), 2)
    }).pipe(Effect.provide(environment)),
  )

  it.effect('three rate limits in a row fail with the rate-limit error and make no fourth call', () =>
    Effect.gen(function* () {
      const server = yield* rateLimited(Number.POSITIVE_INFINITY, '2')
      const kernel = yield* kernelOn(server.baseUrl)
      const finished = yield* Ref.make(false)
      const call = yield* Effect.forkChild(Effect.onExit(Effect.flip(collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi'))), () => Ref.set(finished, true)))
      yield* Deferred.await(server.first)
      const waited = yield* advanceUntil(Ref.get(finished), 120)
      const error = yield* Fiber.join(call)
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
      assert.strictEqual(error.retryAfterMillis, 2_000)
      assert.isAtLeast(waited, 4_000, 'two waits of the retry-after the provider sent')
      assert.strictEqual(yield* Ref.get(server.calls), 3, 'three attempts: the default budget, and no fourth call')
    }).pipe(Effect.provide(environment)),
  )
})
