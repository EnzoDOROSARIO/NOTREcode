import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert, describe, it } from '@effect/vitest'
import type { Plugin } from '@notrecode/kernel/plugin'
import { ConfigProvider, Effect, Layer, Tracer } from 'effect'
import { HttpClient, HttpServer, HttpServerResponse } from 'effect/http'
import { anthropicProvider } from '../src/anthropic.ts'
import { deepseekProvider } from '../src/deepseek.ts'
import { openAiProvider } from '../src/openai.ts'
import { scriptedModels } from '../src/scripted.ts'
import type { ModelsSettings } from '../src/settings.ts'
import { ask, collect, modelsKernel, recordingTracer, textOf } from './harness.ts'
import anthropic from './fixtures/rate-limits/anthropic-429.json' with { type: 'json' }
import deepseek from './fixtures/rate-limits/deepseek-429.json' with { type: 'json' }
import openai from './fixtures/rate-limits/openai-429.json' with { type: 'json' }

/** One provider's documented 429 (`fixtures/rate-limits/README.md`): the status, the headers and the body it publishes. */
interface RecordedRateLimit {
  readonly provider: string
  readonly status: number
  /** Where the body and the headers come from, and the day they were read: a fixture without a source cites nothing. */
  readonly source: { readonly body: string; readonly headers: string | null; readonly read: string }
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

const fixtures: ReadonlyArray<RecordedRateLimit> = [anthropic, openai, deepseek]

/** A key per provider: the local server never checks it. */
const environment = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    ANTHROPIC_TEST_KEY: 'sk-ant-test-0123456789abcdef',
    OPENAI_TEST_KEY: 'sk-openai-test-0123456789abcdef',
    DEEPSEEK_TEST_KEY: 'sk-deepseek-test-0123456789abcdef',
  }),
)

/**
 * A real HTTP server replaying one recorded 429: the status, the headers and the body the provider documents, unchanged.
 * A provider that publishes no body (DeepSeek) gets an empty one, because no page shows what it sends.
 */
const replaying = (fixture: RecordedRateLimit) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    return yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          if (fixture.body === null) return HttpServerResponse.empty({ status: fixture.status, headers: fixture.headers })
          return yield* HttpServerResponse.json(fixture.body, { status: fixture.status, headers: fixture.headers })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
  })

/**
 * The chain `[model, backup/m]` over the provider's real SDK and a server that answers the recorded 429: the backup
 * model answers, the Finish names the model that failed, and the `models fallback` span says why the chain moved on.
 */
const rescued = (input: {
  readonly plugin: Plugin<HttpClient.HttpClient>
  readonly model: string
  readonly alias: string
  readonly fixture: RecordedRateLimit
}) =>
  Effect.gen(function* () {
    const baseUrl = yield* replaying(input.fixture)
    const { spans, tracer } = recordingTracer()
    const settings: ModelsSettings = {
      accounts: [{ id: 'work', provider: input.fixture.provider, apiKey: `secret:${input.alias}`, baseUrl }],
      fallbacks: [[input.model, 'backup/m']],
    }
    const kernel = yield* modelsKernel([input.plugin, scriptedModels({ provider: 'backup', models: ['m'], turns: [{ text: ['rescued'] }] })], settings)
    const parts = yield* collect(kernel, ask(input.model, 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))
    assert.strictEqual(textOf(parts), 'rescued', 'the backup model answered')
    const finish = parts.find(part => part._tag === 'Finish')
    assert.isDefined(finish, 'the backup model finished the turn')
    assert.deepStrictEqual(finish?.fallbackFrom, { model: input.model, reason: 'rate-limited' })
    const span = spans.find(entry => entry.name === 'models fallback')
    assert.strictEqual(span?.attributes.get('fallback.from'), input.model)
    assert.strictEqual(span?.attributes.get('fallback.reason'), 'rate-limited')
    assert.strictEqual(span?.attributes.get('model.provider'), 'backup')
  })

describe('the documented 429 of each provider falls back to the next model', () => {
  it.effect('every recorded shape cites the page it came from and the day it was read', () =>
    Effect.sync(() => {
      assert.strictEqual(fixtures.length, 3)
      for (const fixture of fixtures) {
        assert.match(fixture.source.body, /^https:\/\//u)
        assert.match(fixture.source.read, /^\d{4}-\d{2}-\d{2}$/u)
        assert.strictEqual(fixture.status, 429)
      }
    }),
  )

  it.live('anthropic: rate_limit_error with retry-after and the anthropic-ratelimit headers', () =>
    rescued({ plugin: anthropicProvider(), model: 'anthropic/claude-sonnet-4-5', alias: 'ANTHROPIC_TEST_KEY', fixture: anthropic }).pipe(
      Effect.provide(environment),
    ),
  )

  it.live('openai: rate_limit_error with slow_down and the x-ratelimit headers', () =>
    rescued({ plugin: openAiProvider(), model: 'openai/gpt-5', alias: 'OPENAI_TEST_KEY', fixture: openai }).pipe(Effect.provide(environment)),
  )

  it.live('deepseek: a bare 429, the only shape its docs publish', () =>
    rescued({ plugin: deepseekProvider(), model: 'deepseek/deepseek-chat', alias: 'DEEPSEEK_TEST_KEY', fixture: deepseek }).pipe(Effect.provide(environment)),
  )
})
