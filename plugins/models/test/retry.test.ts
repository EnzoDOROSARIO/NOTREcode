import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Deferred, Effect, Fiber, Layer } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { TestClock } from 'effect/testing'
import { anthropicProvider } from '../src/anthropic.ts'
import type { ModelsSettings } from '../src/config.ts'
import { type ScriptedTurn, scriptedModels } from '../src/scripted.ts'
import { ask, collect, modelsKernel, modelsKernelWith, textOf } from './harness.ts'

/** A key for the anthropic account below: the test server never checks it. */
const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ ANTHROPIC_TEST_KEY: 'sk-ant-test-0123456789abcdef' }))

/** Counts the calls a provider received, completing `first` on the first one: the point a retry starts from. */
const counter = (first: Deferred.Deferred<void>) => {
  let calls = 0
  return {
    calls: () => calls,
    onPrompt: () => {
      calls++
      if (calls === 1) Deferred.doneUnsafe(first, Effect.void)
    },
  }
}

/** A kernel whose provider fails with `turn`, then answers `ok`, forked so the test can drive the wait. */
const retrying = (turn: ScriptedTurn, settings: ModelsSettings = {}) =>
  Effect.gen(function* () {
    const first = yield* Deferred.make<void>()
    const seen = counter(first)
    const kernel = yield* modelsKernelWith([scriptedModels({ turns: [turn, { text: ['ok'] }], onPrompt: seen.onPrompt })], settings)
    const call = yield* Effect.forkChild(collect(kernel, ask('scripted/default', 'hi')))
    yield* Deferred.await(first)
    return { call, seen }
  })

/** A real HTTP server standing in for a rate-limited provider: 429 with the header the provider asked for. */
const rateLimited = (retryAfter: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    return yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          return yield* HttpServerResponse.json(
            { type: 'error', error: { type: 'rate_limit_error', message: `upstream rejected key ${request.headers['x-api-key'] ?? 'none'}` } },
            { status: 429, headers: { 'retry-after': retryAfter } },
          )
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
  })

describe('retrying a rate-limited call', () => {
  it.effect('waits the retry-after the provider asked, on by default, and answers on the next attempt', () =>
    Effect.gen(function* () {
      const { call, seen } = yield* retrying({ fail: 'rate-limited', retryAfterSeconds: 3 })
      yield* TestClock.adjust('2999 millis')
      assert.strictEqual(seen.calls(), 1, 'still waiting: the provider asked for 3 s')
      yield* TestClock.adjust('1 millis')
      assert.strictEqual(textOf(yield* Fiber.join(call)), 'ok')
      assert.strictEqual(seen.calls(), 2)
    }),
  )

  it.effect('a 503 overload with a retry-after header waits that long too', () =>
    Effect.gen(function* () {
      const { call, seen } = yield* retrying({ fail: 'overloaded', retryAfterSeconds: 3 })
      yield* TestClock.adjust('2999 millis')
      assert.strictEqual(seen.calls(), 1)
      yield* TestClock.adjust('1 millis')
      assert.strictEqual(textOf(yield* Fiber.join(call)), 'ok')
      assert.strictEqual(seen.calls(), 2)
    }),
  )

  it.effect('a wait longer than maxDelayMillis fails at once with what the provider asked', () =>
    Effect.gen(function* () {
      const first = yield* Deferred.make<void>()
      const seen = counter(first)
      const kernel = yield* modelsKernelWith([scriptedModels({ turns: [{ fail: 'rate-limited', retryAfterSeconds: 120 }], onPrompt: seen.onPrompt })], {
        retry: { maxDelayMillis: 30_000 },
      })
      const error = yield* Effect.flip(collect(kernel, ask('scripted/default', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
      assert.strictEqual(error.retryAfterMillis, 120_000)
      assert.strictEqual(seen.calls(), 1)
    }),
  )

  it.effect('retries: 0 keeps the old behavior: one attempt, no wait', () =>
    Effect.gen(function* () {
      const first = yield* Deferred.make<void>()
      const seen = counter(first)
      const kernel = yield* modelsKernelWith([scriptedModels({ turns: [{ fail: 'rate-limited', retryAfterSeconds: 1 }], onPrompt: seen.onPrompt })], {
        retry: { retries: 0 },
      })
      const error = yield* Effect.flip(collect(kernel, ask('scripted/default', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
      assert.strictEqual(seen.calls(), 1)
    }),
  )

  it.effect('a stream that already emitted parts is never replayed', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernelWith([scriptedModels({ turns: [{ text: ['half'], failAfterParts: 'rate-limited' }] })])
      const error = yield* Effect.flip(collect(kernel, ask('scripted/default', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
    }),
  )

  it.live('a 429 over HTTP carries the retry-after the provider sent', () =>
    Effect.gen(function* () {
      const baseUrl = yield* rateLimited('2')
      const kernel = yield* modelsKernel([anthropicProvider()], {
        accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl }],
        retry: { retries: 0 },
      })
      const error = yield* Effect.flip(collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
      assert.strictEqual(error.retryAfterMillis, 2_000)
    }).pipe(Effect.provide(environment)),
  )
})
