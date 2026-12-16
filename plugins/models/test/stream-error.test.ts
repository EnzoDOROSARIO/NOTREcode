import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { ModelError } from '../src/contracts.ts'
import { openAiProvider } from '../src/openai.ts'
import { ask, collect, modelsKernel } from './harness.ts'

/** One Responses API SSE stream that starts normally, then sends an error part inside the 200 stream. */
const errorStream = (payload: Readonly<Record<string, Schema.Json>>) =>
  [
    'event: response.created',
    `data: ${JSON.stringify({ type: 'response.created', sequence_number: 0, response: { id: 'resp_1', object: 'response', created_at: 0, status: 'in_progress', model: 'gpt-5', output: [] } })}`,
    '',
    'event: response.output_text.delta',
    `data: ${JSON.stringify({ type: 'response.output_text.delta', sequence_number: 1, item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'partial ', logprobs: [] })}`,
    '',
    'event: error',
    `data: ${JSON.stringify({ type: 'error', sequence_number: 2, ...payload })}`,
    '',
    '',
  ].join('\n')

const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ OPENAI_TEST_KEY: 'sk-openai-test' }))

const sseServer = (body: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(Effect.succeed(HttpServerResponse.text(body, { contentType: 'text/event-stream' })))
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return baseUrl
  })

/** One OpenAI call against a 200 stream carrying an error part, with the plugin's retry wrapper off. */
const streamFailure = (payload: Readonly<Record<string, Schema.Json>>) =>
  Effect.gen(function* () {
    const baseUrl = yield* sseServer(errorStream(payload))
    const kernel = yield* modelsKernel([openAiProvider()], {
      accounts: [{ id: 'work', provider: 'openai', apiKey: 'secret:OPENAI_TEST_KEY', baseUrl }],
    })
    return yield* Effect.flip(collect(kernel, ask('openai/gpt-5', 'hi')))
  }).pipe(Effect.provide(environment))

describe('an error part inside a 200 SSE stream', () => {
  it.live('maps an overloaded error code to the retryable overloaded reason', () =>
    Effect.gen(function* () {
      const error = yield* streamFailure({ code: 'server_is_overloaded', message: 'Overloaded', param: null })
      assert(error._tag === 'ModelError')
      assert.instanceOf(error, ModelError)
      assert.strictEqual(error.reason, 'overloaded')
      assert.strictEqual(error.retryable, true)
      assert.include(error.message, 'server_is_overloaded')
    }),
  )

  it.live('maps a rate limit error code to rate-limited', () =>
    Effect.gen(function* () {
      const error = yield* streamFailure({ code: 'rate_limit_exceeded', message: 'Slow down', param: null })
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'rate-limited')
      assert.strictEqual(error.retryable, true)
    }),
  )

  it.live('maps a 5xx status in the error payload to server', () =>
    Effect.gen(function* () {
      const error = yield* streamFailure({ code: 'server_error', message: 'gateway blew up', param: null, status: 500 })
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'server')
      assert.strictEqual(error.status, 500)
      assert.strictEqual(error.retryable, true)
    }),
  )
})
