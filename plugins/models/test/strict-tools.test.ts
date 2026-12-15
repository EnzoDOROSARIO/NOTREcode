import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { openAiCompatibleProvider } from '../src/openai-compatible.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

const chunk = (fields: Readonly<Record<string, Schema.Json>>) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'm', ...fields })}`

const answer = [
  chunk({ choices: [{ index: 0, delta: { content: 'cached' }, finish_reason: null }] }),
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
  'data: [DONE]',
  '',
  '',
].join('\n\n')

const StrictFunction = Schema.Struct({
  strict: Schema.optionalKey(Schema.Boolean),
  parameters: Schema.optionalKey(Schema.Json),
})
type StrictFunction = typeof StrictFunction.Type

const ChatBody = Schema.Struct({
  tools: Schema.optionalKey(Schema.Array(Schema.Struct({ function: Schema.optionalKey(StrictFunction) }))),
})
type ChatBody = typeof ChatBody.Type

const isObject = (value: Schema.Json | undefined): value is Record<string, Schema.Json> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A strict-mode provider refuses an object schema whose `properties` keys are not all in `required`, or that allows extras. */
const strictCompliant = (node: Schema.Json): boolean => {
  if (Array.isArray(node)) return node.every(strictCompliant)
  if (!isObject(node)) return true
  if (node.type === 'object') {
    if (node.additionalProperties !== false) return false
    const properties = isObject(node.properties) ? node.properties : {}
    const required = Array.isArray(node.required) ? node.required : []
    for (const key of Object.keys(properties)) if (!required.includes(key)) return false
  }
  return Object.values(node).every(strictCompliant)
}

const toolsCompliant = (body: ChatBody): boolean =>
  (body.tools ?? []).every(tool => {
    const fn = tool.function
    if (fn === undefined || fn.strict !== true) return true
    return fn.parameters === undefined || strictCompliant(fn.parameters)
  })

const strictServer = () =>
  Effect.gen(function* () {
    const received: Array<ChatBody> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const body = yield* Schema.decodeUnknownEffect(ChatBody)(yield* request.json)
          received.push(body)
          if (!toolsCompliant(body)) {
            return HttpServerResponse.jsonUnsafe(
              { error: { message: 'Invalid parameter: strict 模式下 tools 定义不合规', type: 'invalid_request_error' } },
              { status: 400 },
            )
          }

          return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, received }
  })

describe('strict-mode tool schemas', () => {
  it.live('sends JSON-schema tools with an optional key as non-strict', () =>
    Effect.gen(function* () {
      const server = yield* strictServer()
      const kernel = yield* modelsKernel([openAiCompatibleProvider({ id: 'compat', baseUrl: server.baseUrl, catalog: [{ name: 'm' }] })], {
        accounts: [{ id: 'k', provider: 'compat', apiKey: 'secret:COMPAT_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const request = {
        ...ask('compat/m', 'hi'),
        tools: [
          {
            name: 'fs_read',
            description: 'read',
            parameters: {
              type: 'object',
              properties: { path: { type: 'string' }, limit: { type: 'integer' } },
              required: ['path'],
              additionalProperties: false,
            },
          },
        ],
      }
      const parts = yield* collect(kernel, request)
      assert.strictEqual(textOf(parts), 'cached')
      assert.strictEqual(server.received[0]?.tools?.[0]?.function?.strict, false)
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ COMPAT_TEST_KEY: 'sk-compat-test' })))),
  )
})
