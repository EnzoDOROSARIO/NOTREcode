import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Deferred, Effect, Exit, Layer, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { ModelPart } from '../src/contracts.ts'
import { modelsInvoke } from '../src/contracts.ts'
import { deepseekProvider } from '../src/deepseek.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

/** A key for the deepseek account below: the test server never checks it. */
const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' }))

/** One chat-completions chunk line of the SSE stream the provider should answer with. */
const chunk = (delta: string | undefined, finishReason: 'stop' | null) =>
  `data: ${JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'deepseek-flash',
    choices: [{ index: 0, delta: delta === undefined ? {} : { content: delta }, finish_reason: finishReason }],
  })}\n\n`

const answer = [chunk('Hel', null), chunk('lo', null), chunk(undefined, 'stop'), 'data: [DONE]\n\n'].join('')

/** The page a gateway serves instead of an answer: 200, `text/html`, no model data in it. */
const challengePage = '<!doctype html><html><head><title>Just a moment…</title></head><body>Checking your browser</body></html>'

/** A real HTTP server whose `n`-th request gets `reply(n)`; it counts the requests the provider made. */
const gateway = (reply: (call: number) => HttpServerResponse.HttpServerResponse) =>
  Effect.gen(function* () {
    let calls = 0
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          yield* HttpServerRequest.HttpServerRequest

          calls++
          return reply(calls)
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, calls: () => calls }
  })

/** The page Cloudflare serves when it wants a challenge solved: branded by the two headers it always sends. */
const brandedPage = () =>
  HttpServerResponse.text(challengePage, {
    contentType: 'text/html',
    headers: { server: 'cloudflare', 'cf-ray': '8f0a1b2c3d4e5f60-AMS', 'retry-after': '3' },
  })

const plainPage = () => HttpServerResponse.text(challengePage, { contentType: 'text/html' })

const answerStream = () => HttpServerResponse.text(answer, { contentType: 'text/event-stream' })

const kernelFor = (baseUrl: string) =>
  modelsKernel([deepseekProvider()], {
    accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl }],
    // One more try, no wait: a branded page is worth retrying, and the test must not spend a second finding out.
    retry: { retries: 1, baseDelayMillis: 0 },
  })

describe('a gateway that answers 200 with an HTML page', () => {
  it.live('a branded challenge page is retried, and the retry is the answer the caller sees', () =>
    Effect.gen(function* () {
      const server = yield* gateway(call => (call === 1 ? brandedPage() : answerStream()))
      const kernel = yield* kernelFor(server.baseUrl)
      const parts = yield* collect(kernel, ask('deepseek/deepseek-flash', 'hi'))
      assert.strictEqual(textOf(parts), 'Hello')
      assert.strictEqual(parts.at(-1)?._tag, 'Finish')
      assert.strictEqual(server.calls(), 2)
    }).pipe(Effect.provide(environment)),
  )

  it.live('an unbranded page is a wrong endpoint: one request, and an invalid-request error', () =>
    Effect.gen(function* () {
      const server = yield* gateway(() => plainPage())
      const kernel = yield* kernelFor(server.baseUrl)
      const error = yield* Effect.flip(collect(kernel, ask('deepseek/deepseek-flash', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'invalid-request')
      assert.include(error.message, 'Expected JSON or SSE, not HTML')
      // The page itself never reaches the caller: it is not a model answer and not an error body to read.
      assert.notInclude(error.message, 'Checking your browser')
      assert.strictEqual(server.calls(), 1)
    }).pipe(Effect.provide(environment)),
  )

  it.live('an ordinary SSE answer is untouched', () =>
    Effect.gen(function* () {
      const server = yield* gateway(() => answerStream())
      const kernel = yield* kernelFor(server.baseUrl)
      const parts = yield* collect(kernel, ask('deepseek/deepseek-flash', 'hi'))
      assert.strictEqual(textOf(parts), 'Hello')
      assert.strictEqual(server.calls(), 1)
    }).pipe(Effect.provide(environment)),
  )

  it.live('a stream that already sent text is never replayed when it breaks', () =>
    Effect.gen(function* () {
      // The cut waits for the caller to have the first part, so the break lands on a stream that is already open.
      const opened = yield* Deferred.make<void>()
      const server = yield* gateway(() =>
        HttpServerResponse.stream(
          Stream.concat(
            Stream.make(new TextEncoder().encode(chunk('half', null))),
            Stream.concat(Stream.drain(Stream.fromEffect(Deferred.await(opened))), Stream.fail(new Error('gateway cut the stream'))),
          ),
          { contentType: 'text/event-stream' },
        ),
      )
      const kernel = yield* kernelFor(server.baseUrl)
      const parts: Array<ModelPart> = []
      const exit = yield* kernel.stream(modelsInvoke, ask('deepseek/deepseek-flash', 'hi')).pipe(
        Stream.tap(part =>
          Effect.sync(() => {
            parts.push(part)
            if (part._tag === 'TextDelta') Deferred.doneUnsafe(opened, Effect.void)
          }),
        ),
        Stream.runDrain,
        Effect.exit,
      )
      assert.isTrue(Exit.isFailure(exit))
      assert.isTrue(parts.some(part => part._tag === 'TextDelta'))
      assert.strictEqual(server.calls(), 1)
    }).pipe(Effect.provide(environment)),
  )
})
