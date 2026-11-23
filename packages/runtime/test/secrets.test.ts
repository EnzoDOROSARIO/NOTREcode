import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Layer, Redacted } from 'effect'
import { layerEnvSecrets, SecretNotFound, Secrets } from '../src/index.ts'

const value = 'tok-3f9a-very-secret'

const secretsFrom = (env: Record<string, string>, mapping?: Record<string, string>) =>
  layerEnvSecrets(mapping ? { mapping } : {}).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))))

describe('secrets', () => {
  it.effect('secret:ALIAS reads MAOCODE_SECRET_<ALIAS>, or the variable the mapping names', () =>
    Effect.gen(function* () {
      const byConvention = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:cli_token')).pipe(
        Effect.provide(secretsFrom({ MAOCODE_SECRET_CLI_TOKEN: value })),
      )
      assert.strictEqual(Redacted.value(byConvention), value)
      const mapped = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:ANTHROPIC')).pipe(
        Effect.provide(secretsFrom({ ANTHROPIC_API_KEY: value }, { ANTHROPIC: 'ANTHROPIC_API_KEY' })),
      )
      assert.strictEqual(Redacted.value(mapped), value)
    }),
  )

  it.effect('a resolved value never prints: string, JSON and template show <redacted>', () =>
    Effect.gen(function* () {
      const secret = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:X')).pipe(
        Effect.provide(secretsFrom({ MAOCODE_SECRET_X: value })),
      )
      const printed = [String(secret), JSON.stringify({ secret }), `${secret}`]
      for (const text of printed) assert.notInclude(text, value)
      assert.include(printed[0], '<redacted>')
    }),
  )

  it.effect('a missing secret names the variable to set, never a value', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve('secret:MISSING')).pipe(Effect.provide(secretsFrom({ OTHER: value }))),
      )
      assert.instanceOf(error, SecretNotFound)
      assert.deepInclude(error, { ref: 'secret:MISSING', variable: 'MAOCODE_SECRET_MISSING' })
      assert.include(error.message, 'export MAOCODE_SECRET_MISSING')
      assert.notInclude(error.message, value)
    }),
  )
})
