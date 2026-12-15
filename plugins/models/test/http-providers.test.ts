import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { deepseekProvider } from '../src/deepseek.ts'
import { ask, collect, modelsKernel, textOf } from './harness.ts'

interface ChunkChoice {
  readonly delta: { readonly role?: 'assistant'; readonly content?: string }
  readonly finish_reason: 'stop' | null
}

interface ChunkUsage {
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly total_tokens: number
}

const chunk = (choice: ChunkChoice, usage?: ChunkUsage) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'deepseek-chat', choices: [{ index: 0, ...choice }], usage })}\n\n`

const completion = [
  chunk({ delta: { role: 'assistant', content: 'Hel' }, finish_reason: null }),
  chunk({ delta: { content: 'lo' }, finish_reason: null }),
  chunk({ delta: {}, finish_reason: 'stop' }, { prompt_tokens: 1_000, completion_tokens: 10, total_tokens: 1_010 }),
  'data: [DONE]\n\n',
].join('')

/** A real HTTP server speaking chat completions; it keeps what each request carried for the assertions. */
const chatServer = Effect.gen(function* () {
  const received: Array<{ readonly authorization: string | undefined; readonly body: unknown }> = []
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        received.push({ authorization: request.headers['authorization'], body: yield* request.json })

        return HttpServerResponse.text(completion, { contentType: 'text/event-stream' })
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, received }
})

describe('OpenAI-compatible provider over HTTP', () => {
  it.live('sends the bearer key, the tools as JSON Schema and the token limit, and streams the answer back', () =>
    Effect.gen(function* () {
      const server = yield* chatServer
      const kernel = yield* modelsKernel([deepseekProvider()], {
        accounts: [{ id: 'work', provider: 'deepseek', apiKey: 'secret:DEEPSEEK_TEST_KEY', baseUrl: server.baseUrl }],
      })
      const parts = yield* collect(kernel, {
        ...ask('deepseek/deepseek-chat', 'hi'),
        system: 'be terse',
        maxOutputTokens: 256,
        tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }],
      })
      assert.strictEqual(textOf(parts), 'Hello')
      const finish = parts.at(-1)
      assert(finish?._tag === 'Finish')
      assert.strictEqual(finish.usage.inputTokens, 1_000)
      assert.strictEqual(finish.usage.outputTokens, 10)
      assert.isTrue(finish.measured)
      assert.strictEqual(finish.account, 'work')
      // 1000 × $0.28 + 10 × $0.42 per million tokens
      assert.strictEqual(finish.costMicros, 280 + 4)

      const [request] = server.received
      assert.strictEqual(request?.authorization, 'Bearer sk-deepseek-test')
      assert.deepInclude(request?.body, { model: 'deepseek-chat', max_tokens: 256 })
      assert.include(JSON.stringify(request?.body), '"name":"read"')
      assert.include(JSON.stringify(request?.body), '"required":["path"]')
      assert.include(JSON.stringify(request?.body), 'be terse')

      // The account that paid reaches the usage row, so `usage.report --by account` can name it.
      const byAccount = yield* kernel.invoke(usageReport, { groupBy: 'account' })
      assert.deepStrictEqual(
        byAccount.groups.map(group => [group.key, group.calls, group.costMicros]),
        [['work', 1, 284]],
      )
      const byProvider = yield* kernel.invoke(usageReport, { groupBy: 'provider' })
      assert.deepStrictEqual(
        byProvider.groups.map(group => [group.key, group.calls]),
        [['deepseek', 1]],
      )
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ DEEPSEEK_TEST_KEY: 'sk-deepseek-test' })))),
  )
})
