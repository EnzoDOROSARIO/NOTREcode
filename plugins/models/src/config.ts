import { Context, Effect, Layer, Option, Schema } from 'effect'
import { ModelId, Price } from './contracts.ts'

export const Account = Schema.Struct({
  id: Schema.String,
  /** The provider prefix of the models this account pays for: `anthropic`, `openai`, `deepseek`, `openrouter`, … */
  provider: Schema.String,
  /** A `secret:ALIAS` reference, resolved by the `Secrets` service on use. Never the key itself. */
  apiKey: Schema.String.check(Schema.isPattern(/^secret:[A-Za-z_][A-Za-z0-9_]*$/)),
  baseUrl: Schema.optionalKey(Schema.String),
})
export type Account = typeof Account.Type

export const ModelsSettings = Schema.Struct({
  accounts: Schema.optionalKey(Schema.Array(Account)),
  /** Each chain starts with the model callers ask for; retryable failures move to the next model. */
  fallbacks: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(ModelId))),
  /** Overrides a provider's default price for a model id. */
  prices: Schema.optionalKey(Schema.Record(Schema.String, Price)),
  /** Tries per model before falling back; 1 means fall back on the first retryable failure. */
  attemptsPerModel: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
})
export type ModelsSettings = typeof ModelsSettings.Type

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
