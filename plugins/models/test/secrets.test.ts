import { assert, describe, it } from '@effect/vitest'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { ConfigProvider, Effect, Layer, Redacted, Stream, Tracer } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { modelsInvoke } from '../src/contracts.ts'
import { anthropicProvider } from '../src/anthropic.ts'
import { scriptedModels } from '../src/scripted.ts'
import { envSecrets, Secrets } from '../src/secrets.ts'
import { ask, collect, modelsKernel, recordingTracer, textOf } from './harness.ts'

const secret = 'sk-ant-test-0123456789abcdef'
const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ ANTHROPIC_TEST_KEY: secret }))

/**
 * A real HTTP server standing in for a misbehaving provider: it answers with `status` and echoes the key it received
 * in the error body, the worst case for a leak.
 */
const echoingProvider = (status: number) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    return yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const key = request.headers['x-api-key'] ?? 'none'
          return yield* HttpServerResponse.json(
            { type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'api_error', message: `upstream rejected key ${key}` } },
            { status },
          )
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
  })

const everything = (spans: ReadonlyArray<Tracer.NativeSpan>) =>
  JSON.stringify(
    spans.map(span => ({ name: span.name, attributes: [...span.attributes.entries()], events: span.events, status: span.status })),
    (_, value) => (typeof value === 'bigint' ? value.toString() : value),
  )

describe('secrets', () => {
  it.effect('envSecrets resolves secret:ALIAS from the config provider and keeps it redacted', () =>
    Effect.gen(function* () {
      const secrets = yield* Secrets
      const value = yield* secrets.resolve('secret:ANTHROPIC_TEST_KEY')
      assert.strictEqual(Redacted.value(value), secret)
      assert.notInclude(String(value), secret)
      const missing = yield* Effect.flip(secrets.resolve('secret:NOT_SET_ANYWHERE'))
      assert.match(missing.message, /NOT_SET_ANYWHERE is not set/)
      const notReference = yield* Effect.flip(secrets.resolve(secret))
      assert.notInclude(notReference.message, secret.slice(7))
    }).pipe(Effect.provide(envSecrets), Effect.provide(environment)),
  )

  it.effect('an account whose secret is unset fails with a recovery path, before any request', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([anthropicProvider()], { accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_UNSET_KEY' }] })
      const error = yield* Effect.flip(collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi')))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'missing-account')
      assert.match(error.message, /ANTHROPIC_UNSET_KEY/)
    }),
  )

  it.effect('settings reject a literal key where a reference belongs', () =>
    Effect.gen(function* () {
      const rejected = yield* Effect.flip(modelsKernel([], { accounts: [{ id: 'work', provider: 'anthropic', apiKey: secret }] }))
      assert.strictEqual(rejected._tag, 'SchemaError')
    }),
  )

  it.live('a provider echoing the key in its error: the key reaches neither the error, the wire nor any span', () =>
    Effect.gen(function* () {
      const baseUrl = yield* echoingProvider(500)
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([anthropicProvider()], {
        accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl }],
      })
      const error = yield* Effect.flip(collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi'))).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert(error._tag === 'ModelError')
      assert.strictEqual(error.reason, 'server')
      assert.strictEqual(error.status, 500)
      assert.notInclude(error.message, 'upstream rejected', 'a 5xx body, which echoes the key, is never repeated')
      assert.notInclude(JSON.stringify(error), secret)
      assert.notInclude(String(error), secret)

      const wire = yield* Effect.flip(Stream.runCollect(kernel.streamEncoded('models.invoke', ask('anthropic/claude-sonnet-4-5', 'hi'))))
      assert.notInclude(JSON.stringify(wire), secret)

      assert.isAbove(spans.length, 0)
      assert.notInclude(everything(spans), secret)
    }).pipe(Effect.provide(environment)),
  )

  it.live('a real provider rate limit falls back to the next model in the chain', () =>
    Effect.gen(function* () {
      const baseUrl = yield* echoingProvider(429)
      const { spans, tracer } = recordingTracer()
      const kernel = yield* modelsKernel([anthropicProvider(), scriptedModels({ provider: 'backup', models: ['m'], turns: [{ text: ['rescued'] }] })], {
        accounts: [{ id: 'work', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_TEST_KEY', baseUrl }],
        fallbacks: [['anthropic/claude-sonnet-4-5', 'backup/m']],
      })
      const parts = yield* collect(kernel, ask('anthropic/claude-sonnet-4-5', 'hi')).pipe(Effect.provideService(Tracer.Tracer, tracer))
      assert.strictEqual(textOf(parts), 'rescued')
      const span = spans.find(entry => entry.name === 'models fallback')
      assert.strictEqual(span?.attributes.get('fallback.from'), 'anthropic/claude-sonnet-4-5')
      assert.strictEqual(span?.attributes.get('fallback.reason'), 'rate-limited')
      assert.strictEqual(span?.attributes.get('model.provider'), 'backup')
      assert.notInclude(everything(spans), secret)
    }).pipe(Effect.provide(environment)),
  )

  it.effect('models.invoke is registered once even with several providers', () =>
    Effect.gen(function* () {
      const kernel = yield* modelsKernel([anthropicProvider(), scriptedModels({ turns: [] })])
      const operation = yield* kernel.operation('models.invoke')
      assert.strictEqual(operation, modelsInvoke)
    }),
  )
})
