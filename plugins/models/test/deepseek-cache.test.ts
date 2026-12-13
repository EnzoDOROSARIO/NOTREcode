import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, type Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { deepseekProvider } from '../src/deepseek.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

const chunk = (fields: Readonly<Record<string, Schema.Json>>) =>
  `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'deepseek-flash', ...fields })}`

/**
 * One streamed chat completion as DeepSeek reports it: the cache hits arrive in `prompt_cache_hit_tokens` /
 * `prompt_cache_miss_tokens` (https://api-docs.deepseek.com/guides/kv_cache), with no `prompt_tokens_details`.
 */
const answer = [
  chunk({ choices: [{ index: 0, delta: { content: 'cached' }, finish_reason: null }] }),
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
  chunk({
    choices: [],
    usage: { prompt_tokens: 1_000, completion_tokens: 5, total_tokens: 1_005, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 },
  }),
  'data: [DONE]',
  '',
  '',
].join('\n\n')

/** A real HTTP server speaking the chat-completions stream; it keeps each request body for the assertions. */
const deepseekServer = (body: string) =>
  Effect.gen(function* () {
    const received: Array<unknown> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          received.push(yield* request.json)

          return HttpServerResponse.text(body, { contentType: 'text/event-stream' })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { baseUrl, received }
  })

describe('DeepSeek cache accounting over HTTP', () => {
  it.live('reports prompt_cache_hit_tokens as cachedTokens, priced at the cached rate', () =>
    Effect.gen(function* () {
      const server = yield* deepseekServer(answer)
      const kernel = yield* modelsKernel([deepseekProvider()], {
        accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const parts = yield* collect(kernel, ask('deepseek/deepseek-flash', 'cached prefix'))
      assert.strictEqual(textOf(parts), 'cached')
      const finish = parts.at(-1)
      assert(finish?._tag === 'Finish')
      assert.strictEqual(finish.usage.cachedTokens, 800)
      // Every prompt token, read from cache or not: DeepSeek reports both counts, and the miss count is the rest.
      assert.strictEqual(finish.usage.inputTokens, 1_000)
      assert.strictEqual(finish.usage.outputTokens, 5)
      // 200 uncached × $0.30 + 800 read × $0.006 + 5 out × $1.20 per million tokens
      assert.strictEqual(finish.costMicros, 60 + 5 + 6)
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' })))),
  )

  it.live('prefers the DeepSeek count when the answer also carries an OpenAI cached_tokens', () =>
    Effect.gen(function* () {
      // Both fields, disagreeing: DeepSeek counted the cache hits, so its number is the one that reaches the caller.
      const both = answer.replace('"prompt_cache_miss_tokens":200', '"prompt_cache_miss_tokens":200,"prompt_tokens_details":{"cached_tokens":100}')
      const server = yield* deepseekServer(both)
      const kernel = yield* modelsKernel([deepseekProvider()], {
        accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const parts = yield* collect(kernel, ask('deepseek/deepseek-flash', 'cached prefix'))
      const finish = parts.at(-1)
      assert(finish?._tag === 'Finish')
      assert.strictEqual(finish.usage.cachedTokens, 800)
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' })))),
  )
})
