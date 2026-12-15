import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Stream, type Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { deepseekProvider } from '../src/deepseek.ts'
import { ask, collect, modelsKernel } from './harness.ts'

const chunk = (fields: Readonly<Record<string, Schema.Json>>) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', ...fields })}\n\n`

/** A real HTTP server whose chat-completions stream body is the given bytes stream. */
const stallServer = (body: Stream.Stream<Uint8Array>) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          yield* request.text

          return HttpServerResponse.stream(body, { contentType: 'text/event-stream' })
        }),
      )

      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl }
  })

const kernelFor = (server: { readonly baseUrl: string }) =>
  modelsKernel([deepseekProvider()], {
    retry: { retries: 0 },
    streamTimeouts: { firstByteMillis: 300, idleMillis: 300 },
    accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl: server.baseUrl }],
  })

const secrets = ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' }))

describe('a model stream that stalls', () => {
  it.live('fails with a retryable stalled error when it goes idle between parts', () =>
    Effect.gen(function* () {
      const server = yield* stallServer(
        Stream.concat(
          Stream.make(new TextEncoder().encode(chunk({ choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }] }))),
          Stream.never,
        ),
      )
      const kernel = yield* kernelFor(server)
      const error = yield* Effect.flip(collect(kernel, ask('deepseek/deepseek-flash', 'stall idle')))
      assert.strictEqual(error._tag, 'ModelError')
      if (error._tag !== 'ModelError') return
      assert.strictEqual(error.reason, 'stalled')
      assert.strictEqual(error.retryable, true)
      assert.match(error.message, /idle/u)
    }).pipe(Effect.provide(secrets)),
  )

  it.live('fails with a retryable stalled error when the first byte never arrives', () =>
    Effect.gen(function* () {
      const server = yield* stallServer(Stream.never)
      const kernel = yield* kernelFor(server)
      const error = yield* Effect.flip(collect(kernel, ask('deepseek/deepseek-flash', 'stall first')))
      assert.strictEqual(error._tag, 'ModelError')
      if (error._tag !== 'ModelError') return
      assert.strictEqual(error.reason, 'stalled')
      assert.strictEqual(error.retryable, true)
      assert.match(error.message, /first/u)
    }).pipe(Effect.provide(secrets)),
  )
})
