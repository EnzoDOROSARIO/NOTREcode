import { Schema } from 'effect'

/** A kind as the settings registry shows it. */
const Kind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))

/** What `plugins.builtin.leftovers.config` holds. */
export const LeftoversSettings = Schema.Struct({
  /** The kinds to fan out over. Default `process`, `workspace`, `unlanded-thread`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs. */
  kinds: Schema.optionalKey(Schema.Array(Kind)).annotate({
    description:
      'The kinds to fan out over. Default `process`, `workspace`, `unlanded-thread`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs.',
  }),
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'Grace period: a leftover younger than this many days is left alone. Default 7.',
  }),
  /** Hours without a write before a live thread holding unlanded work is listed as an idle thread. Default 6. */
  idleThreadHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8760 }))).annotate({
    description:
      'Hours without a write before a live thread whose workspace holds unlanded work is listed as an idle thread (kind `unlanded-thread`). Its own threshold: auto-archive still waits `threads.archiveAfterDays`. Default 6.',
  }),
  /** Answer the last scan while it is fresh, instead of scanning again each time the panel opens. Default off. */
  autoScan: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Answer the last scan while it is fresh, instead of scanning again each time the Leftovers panel opens. Default off.',
  }),
  /** How long a scan stays fresh with auto-scan on, and how often auto-reap sweeps. Default 60. */
  autoScanIntervalMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'How many minutes a scan stays fresh while auto-scan is on, and how often auto-reap sweeps. Default 60.',
  }),
  /** Remove removable thread workspaces and JJ workspaces on a timer, without force. Default off. */
  autoReap: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Every autoScanIntervalMinutes, remove the thread workspaces and JJ workspaces a removal would take, without force: one holding unlanded work, ignored files or a live session stays. Default off.',
  }),
})
export type LeftoversSettings = typeof LeftoversSettings.Type
