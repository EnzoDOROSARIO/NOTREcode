import { secretReferenceFormat } from '@maocode/runtime-contracts/secret-reference'
import { Schema } from 'effect'

/**
 * `secret:ALIAS`: a credential by reference, resolved server-side. The value never appears in config, a log or a
 * verdict.
 */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[\w.-]+$/u, { message: 'a Jev credential is a secret reference such as secret:DSH_JEV_MEMORY, never the key itself' }),
).annotate({ format: secretReferenceFormat })

const Endpoint = Schema.String.check(Schema.isPattern(/^https?:\/\//u, { message: 'an endpoint is an http(s) URL' }))

/** What the adapter uses when the config names nothing; every field below says the same in its description. */
export const jevDefaults = {
  credential: 'secret:DSH_JEV_MEMORY',
  endpoint: 'https://api.typesafe.ai/v1/systemone',
  model: 'jev-latest',
  /** The whole request; a call that takes longer abstains so the caller judges with its own rule. */
  timeoutMillis: 4_000,
  /** The probability at or above which the criteria hold. */
  threshold: 0.5,
  cacheEntries: 256,
  budgetCalls: 500,
  budgetWindowMillis: 86_400_000,
} as const

/**
 * `plugins.builtin.decide.config.jev`: TypeSafe's Jev classifier as a second opinion before the default judge turn.
 * Off by default: it spends an API call per uncached verdict on the owner's key. Every failure (no key, a timeout, a
 * refused status, an unreadable answer, an exhausted budget) abstains, so `decide.ask` falls back to the judge turn it
 * would have used anyway.
 */
export const JevConfig = Schema.Struct({
  /** Ask Jev before the default judge turn. Default false. */
  enabled: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Ask Jev before the default judge turn. Default false.' }),
  /** The `secret:ALIAS` the bearer key resolves from; `secret:DSH_JEV_MEMORY` reuses the key dshfiles keeps. */
  credential: Schema.optionalKey(SecretRef).annotate({ description: 'The secret:ALIAS the bearer key resolves from. Default secret:DSH_JEV_MEMORY.' }),
  /** The classifier endpoint. Default https://api.typesafe.ai/v1/systemone. */
  endpoint: Schema.optionalKey(Endpoint).annotate({ description: 'The classifier endpoint. Default https://api.typesafe.ai/v1/systemone.' }),
  /** The model the endpoint classifies with. Default jev-latest. */
  model: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The model the endpoint classifies with. Default jev-latest.' }),
  /** The whole call, in milliseconds; a slower answer abstains. Default 4000. */
  timeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 60_000 }))).annotate({
    description: 'The whole call, in milliseconds; a slower answer abstains. Default 4000.',
  }),
  /** Jev's probability at or above which the criteria count as met. Default 0.5. */
  threshold: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))).annotate({
    description: "Jev's probability at or above which the criteria count as met. Default 0.5.",
  }),
  /** Verdicts kept in memory by input hash; 0 turns the cache off. Default 256. */
  cacheEntries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))).annotate({
    description: 'Verdicts kept in memory by input hash; 0 turns the cache off. Default 256.',
  }),
  /** What this installation may spend on Jev: at most `calls` per `windowMillis`, then it abstains until the window moves. */
  budget: Schema.optionalKey(
    Schema.Struct({
      /** Calls per window; 500 by default. Each call that reaches the endpoint counts, a cache hit does not. */
      calls: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))).annotate({
        description: 'Calls per window; 500 by default. Each call that reaches the endpoint counts, a cache hit does not.',
      }),
      /** The rolling window the count is kept over. Default 86400000 (one day). */
      windowMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 31_536_000_000 }))).annotate({
        description: 'The rolling window the count is kept over, in milliseconds. Default 86400000 (one day).',
      }),
    }).annotate({ description: 'What this installation may spend on Jev, per rolling window.' }),
  ),
})
export type JevConfig = typeof JevConfig.Type

/**
 * `plugins.builtin.decide.config.gates`: a judge in front of an operation, declared in config instead of code. Each
 * entry adds one `admit` guard to the operation it names: before the call runs, `decide.ask` reads the question, the
 * criteria and the call's input, and a `fail` refuses the call with the judge's reason. Empty by default: a gate spends
 * one judge call per guarded call.
 */
export const DecisionGate = Schema.Struct({
  /** The operation to guard (`messages.send`); `mao ops list` names them. The judge's own operations cannot be gated. */
  operation: Schema.NonEmptyString.annotate({ description: 'The operation to guard, as `mao ops list` names it (`messages.send`).' }),
  question: Schema.NonEmptyString.annotate({ description: 'What the judge decides before the call runs, as one yes-or-no question.' }),
  criteria: Schema.NonEmptyString.annotate({ description: 'What a pass requires; the judge reads them against the call’s input.' }),
  model: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The model this gate judges with; the judge model when unset.' }),
})
export type DecisionGate = typeof DecisionGate.Type
