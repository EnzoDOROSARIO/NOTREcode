import { Context, Effect, Layer, Option, Schema } from 'effect'
import { Account, ModelId, Price, ReasoningEffort } from './contracts.ts'

export { Account }

export const ModelsSettings = Schema.Struct({
  accounts: Schema.optionalKey(Schema.Array(Account)),
  /** Each chain starts with the model callers ask for; retryable failures move to the next model. */
  fallbacks: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(ModelId))).annotate({
    description: 'Each chain starts with the model callers ask for; retryable failures move to the next model.',
  }),
  /** Overrides a provider's default price for a model id. */
  prices: Schema.optionalKey(Schema.Record(Schema.String, Price)).annotate({ description: "Overrides a provider's default price for a model id." }),
  reasoningEfforts: Schema.optionalKey(Schema.Record(Schema.String, ReasoningEffort)).annotate({
    description: 'Default reasoning effort per model id (or provider prefix) when a request names none; the exact id wins.',
  }),
  /** Tries per model before falling back; 1 means fall back on the first retryable failure. */
  attemptsPerModel: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Tries per model before falling back; 1 means fall back on the first retryable failure.',
  }),
  /** Where `models.catalog.refresh` reads: the models.dev JSON document. */
  catalog: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) })).annotate({
    description: 'Where `models.catalog.refresh` reads: the models.dev JSON document.',
  }),
  /**
   * Retry a rate-limited or overloaded call before giving up. On by default (2 retries, 1 s base, 30 s cap): a 429 that
   * fails outright is worse, and a failed attempt costs no tokens. `retries: 0` turns it off.
   */
  retry: Schema.optionalKey(
    Schema.Struct({
      retries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }))),
      baseDelayMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      maxDelayMillis: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
  ).annotate({
    description:
      'Retry a rate-limited or overloaded call before giving up. On by default (2 retries, 1 s base, 30 s cap): a 429 that fails outright is worse, and a failed attempt costs no tokens. `retries: 0` turns it off.',
  }),
})
export type ModelsSettings = typeof ModelsSettings.Type

/** What `models.retry` does when the settings leave it out: two more tries, never waiting past 30 s. */
export interface RetrySettings {
  readonly retries: number
  readonly baseDelayMillis: number
  readonly maxDelayMillis: number
}

export const defaultRetry: RetrySettings = { retries: 2, baseDelayMillis: 1_000, maxDelayMillis: 30_000 }

export const retrySettings = (settings: ModelsSettings): RetrySettings => ({
  retries: settings.retry?.retries ?? defaultRetry.retries,
  baseDelayMillis: settings.retry?.baseDelayMillis ?? defaultRetry.baseDelayMillis,
  maxDelayMillis: settings.retry?.maxDelayMillis ?? defaultRetry.maxDelayMillis,
})

/** `models.*` settings, provided once at the entry point and shared by every generation. */
export class ModelsConfig extends Context.Service<ModelsConfig, ModelsSettings>()('maocode/models/ModelsConfig') {}

/**
 * Provides settings after checking them against `ModelsSettings` (account ids, `secret:` references, prices), so a
 * literal key typed where a reference belongs fails at startup. Decode external files with the same schema.
 */
export const modelsConfig = (settings: ModelsSettings): Layer.Layer<ModelsConfig, Schema.SchemaError> =>
  Layer.effect(ModelsConfig, Schema.decodeEffect(ModelsSettings)(settings))

const noSettings: ModelsSettings = {}

/** Settings are optional: a scripted provider in a test needs none. */
export const currentSettings = Effect.map(
  Effect.serviceOption(ModelsConfig),
  Option.getOrElse(() => noSettings),
)
