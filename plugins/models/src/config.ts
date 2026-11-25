import { Context, Effect, Layer, Option, Schema } from 'effect'
import { Account, ModelId, Price, ReasoningEffort } from './contracts.ts'

export { Account }

export const ModelsSettings = Schema.Struct({
  accounts: Schema.optionalKey(Schema.Array(Account)),
  /** Each chain starts with the model callers ask for; retryable failures move to the next model. */
  fallbacks: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(ModelId))),
  /** Overrides a provider's default price for a model id. */
  prices: Schema.optionalKey(Schema.Record(Schema.String, Price)),
  reasoningEfforts: Schema.optionalKey(Schema.Record(Schema.String, ReasoningEffort)).annotate({
    description: 'Default reasoning effort per model id (or provider prefix) when a request names none; the exact id wins.',
  }),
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
