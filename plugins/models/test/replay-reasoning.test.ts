import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { type ModelRequest } from '../src/contracts.ts'
import { mistralProvider } from '../src/mistral.ts'
import { opencodeGoProvider } from '../src/opencode-go.ts'
import { collect, modelsKernel, textOf } from './harness.ts'

const answer = [
  `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}`,
  'data: [DONE]',
  '',
  '',
].join('\n\n')

const Body = Schema.Struct({ messages: Schema.Array(Schema.Struct({ role: Schema.String, reasoning_content: Schema.optionalKey(Schema.String) })) })
type Body = typeof Body.Type
const decodeBody = Schema.decodeUnknownEffect(Body)

/** A real chat-completions server that keeps each request body. */
const server = Effect.gen(function* () {
  const received: Array<Body> = []
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        received.push(yield* decodeBody(yield* request.json))

        return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, received }
})

const secondTurn = (model: string): ModelRequest => ({
  model,
  messages: [
    { role: 'user', content: 'first' },
    {
      role: 'assistant',
      content: [
        { _tag: 'Reasoning', text: 'thinking it over' },
        { _tag: 'Text', text: 'answer' },
      ],
    },
    { role: 'user', content: 'second' },
  ],
})

/** The `reasoning_content` the replayed assistant message carried, if any. */
const replayed = (body: Body | undefined) => body?.messages.find(message => message.role === 'assistant')?.reasoning_content

describe('replayed assistant reasoning', () => {
  it.live('Mistral never receives reasoning_content, which its API refuses with 422 extra_forbidden', () =>
    Effect.gen(function* () {
      const http = yield* server
      const kernel = yield* modelsKernel([mistralProvider()], {
        accounts: [{ id: 'mistral-1', provider: 'mistral', apiKey: 'secret:MISTRAL_TEST_KEY', baseUrl: http.baseUrl }],
      })
      assert.strictEqual(textOf(yield* collect(kernel, secondTurn('mistral/deepseek-v4-1-flash-1017'))), 'ok')
      assert.strictEqual(http.received.length, 1)
      assert.isUndefined(replayed(http.received[0]))
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ MISTRAL_TEST_KEY: 'sk-mistral-test' })))),
  )

  it.live('OpenCode Go keeps it: DeepSeek needs its reasoning back to continue a turn', () =>
    Effect.gen(function* () {
      const http = yield* server
      const kernel = yield* modelsKernel([opencodeGoProvider()], {
        accounts: [{ id: 'go', provider: 'opencode-go', apiKey: 'secret:GO_TEST_KEY', baseUrl: http.baseUrl }],
      })
      assert.strictEqual(textOf(yield* collect(kernel, secondTurn('opencode-go/deepseek-v4.1-flash'))), 'ok')
      assert.strictEqual(replayed(http.received[0]), 'thinking it over')
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ GO_TEST_KEY: 'sk-go-test' })))),
  )
})
