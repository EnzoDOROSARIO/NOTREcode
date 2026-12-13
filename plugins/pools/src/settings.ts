import { Schema } from 'effect'

/** What `plugins.builtin.pools.config` holds: the decoded value is the plugin's `PoolsOptions`. */
export const PoolsSettings = Schema.Struct({
  /** Units per model token and per compute slot-second, so a token and a CPU-second sit in one ledger. Default 1 and 1000. */
  rates: Schema.optionalKey(
    Schema.Struct({
      /** Units one model token is worth: a count of tokens, never a key. */
      token: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))),
      /** Units one compute slot-second is worth. */
      slotSecond: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))),
    }),
  ).annotate({ description: 'Units per model token and per compute slot-second, so a token and a CPU-second sit in one ledger. Default 1 and 1000.' }),
  /** Operations a call made under a lease is bounded on. Default models.invoke, fleet.run. */
  boundedOperations: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Operations a call made under a lease is bounded on. Default models.invoke, fleet.run.',
  }),
  /** A new pool's longest lease when pools.create names none. Default 3600000 (one hour). */
  maxLeaseMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 31_536_000_000 }))).annotate({
    description: "A new pool's longest lease when pools.create names none. Default 3600000 (one hour).",
  }),
  /** How long a pool invitation and an offer's execute grant stay valid. Default 30 days. */
  grantTtlMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 60_000, maximum: 31_536_000_000 }))).annotate({
    description: "How long a pool invitation and an offer's execute grant stay valid. Default 30 days.",
  }),
})
export type PoolsSettings = typeof PoolsSettings.Type
