import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { anthropicProvider } from '../src/anthropic.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

const event = (type: string, data: Readonly<Record<string, Schema.Json>>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

/** One streamed Messages API answer that reports 900 of its 1 000 prompt tokens read from the cache. */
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
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 },
    },
  }),
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'cached' } }),
  event('content_block_stop', { index: 0 }),
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }),
  event('message_stop', {}),
].join('')

const Block = Schema.Struct({
  cache_control: Schema.optionalKey(Schema.NullOr(Schema.Struct({ type: Schema.String, ttl: Schema.optionalKey(Schema.String) }))),
})
const Body = Schema.Struct({
  system: Schema.optionalKey(Schema.Array(Block)),
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Array(Block) })),
})
const decodeBody = Schema.decodeUnknownSync(Body)

/** A real HTTP server speaking the Messages API stream; it keeps each request body for the assertions. */
const messagesServer = Effect.gen(function* () {
  const received: Array<unknown> = []
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        received.push(yield* request.json)
        return HttpServerResponse.text(answer, { contentType: 'text/event-stream' })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))
  return { baseUrl, received }
})

const conversation = {
  ...ask('anthropic/claude-sonnet-4-5', 'first'),
  system: 'frozen prefix',
  messages: [
    { role: 'user' as const, content: 'first' },
    { role: 'assistant' as const, content: [{ _tag: 'Text' as const, text: 'ok' }] },
    { role: 'user' as const, content: 'second' },
  ],
}

const breakpointsOf = (body: unknown) => {
  const decoded = decodeBody(body)
  return {
    system: (decoded.system ?? []).map(block => block.cache_control ?? null),
    messages: decoded.messages.map(message => message.content.map(block => block.cache_control ?? null)),
  }
}

describe('Anthropic prompt caching over HTTP', () => {
  it.live('marks the system prompt and the last message with cache_control and reports cache reads as cachedTokens', () =>
    Effect.gen(function* () {
      const server = yield* messagesServer
      const kernel = yield* modelsKernel([anthropicProvider()], {
        accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const parts = yield* collect(kernel, { ...conversation, cache: { ttl: '1h', key: 'thread-1' } })
      assert.strictEqual(textOf(parts), 'cached')
      const finish = parts.at(-1)
      assert(finish?._tag === 'Finish')
      assert.strictEqual(finish.usage.inputTokens, 1_000)
      assert.strictEqual(finish.usage.cachedTokens, 900)
      // 100 × $3 + 900 × $0.30 + 5 × $15 per million tokens
      assert.strictEqual(finish.costMicros, 300 + 270 + 75)

      const marked = breakpointsOf(server.received[0])
      assert.deepStrictEqual(marked.system, [{ type: 'ephemeral', ttl: '1h' }])
      assert.deepStrictEqual(marked.messages, [[null], [null], [{ type: 'ephemeral', ttl: '1h' }]])
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ ANTHROPIC_TEST_KEY: 'sk-ant-test' })))),
  )

  it.live('sends no breakpoint when the request does not ask for caching', () =>
    Effect.gen(function* () {
      const server = yield* messagesServer
      const kernel = yield* modelsKernel([anthropicProvider()], {
        accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl: server.baseUrl }],
      })
      yield* collect(kernel, conversation)
      const marked = breakpointsOf(server.received[0])
      assert.deepStrictEqual(marked.system, [null])
      assert.deepStrictEqual(marked.messages, [[null], [null], [null]])
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ ANTHROPIC_TEST_KEY: 'sk-ant-test' })))),
  )
})
