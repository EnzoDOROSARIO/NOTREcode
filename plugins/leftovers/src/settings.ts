import { Schema } from 'effect'

/** A kind as the settings registry shows it. */
const Kind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))

/** What `plugins.builtin.leftovers.config` holds. */
export const LeftoversSettings = Schema.Struct({
  /** The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs. */
  kinds: Schema.optionalKey(Schema.Array(Kind)).annotate({
    description:
      'The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs.',
  }),
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'Grace period: a leftover younger than this many days is left alone. Default 7.',
  }),
  /** Answer the last scan while it is fresh, instead of scanning again each time the panel opens. Default off. */
  autoScan: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Answer the last scan while it is fresh, instead of scanning again each time the Leftovers panel opens. Default off.',
  }),
  /** How long a scan stays fresh with auto-scan on. Default 60. */
  autoScanIntervalMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'How many minutes a scan stays fresh while auto-scan is on. Default 60.',
  }),
})
export type LeftoversSettings = typeof LeftoversSettings.Type
