import { Schema } from 'effect'
import { InstallOwner, VersionProvider } from './version-contract.ts'

/**
 * What a plan decided for one CLI. `ready` is the only state an update may act on; `current` already reports the target,
 * `manual` names the installer this installation does not drive, and `missing` is not installed at all.
 */
const UpdateTargetState = Schema.Literals(['ready', 'current', 'manual', 'missing'])

export const HarnessUpdateTarget = Schema.Struct({
  provider: VersionProvider,
  executable: Schema.String,
  resolvedPath: Schema.NullOr(Schema.String),
  realPath: Schema.NullOr(Schema.String),
  installOwner: InstallOwner,
  state: UpdateTargetState,
  fromVersion: Schema.NullOr(Schema.String),
  targetVersion: Schema.NullOr(Schema.String),
  channel: Schema.NullOr(Schema.String),
  manager: Schema.NullOr(Schema.Literals(['npm'])),
  /** The exact argv notrecode runs: the resolved manager, fixed words, and one `package@version`. No shell, ever. */
  argv: Schema.Array(Schema.String),
  /** What running it changes on this machine, and what it does not. */
  effects: Schema.String,
  /** How to undo it, or that notrecode will not. */
  rollback: Schema.String,
  /** The physical install an update locks: two CLIs from one npm prefix are never written at once. */
  lockKey: Schema.NullOr(Schema.String),
  /** The immutable decision, compared again just before the side effect: any change means reapproval. */
  fingerprint: Schema.String,
  /** One actionable sentence: the exact step a person runs, or why notrecode refuses. */
  hint: Schema.String,
})
export type HarnessUpdateTarget = typeof HarnessUpdateTarget.Type

export const HarnessUpdatePlan = Schema.Struct({
  planId: Schema.String,
  createdAt: Schema.Number,
  expiresAt: Schema.Number,
  targets: Schema.Array(HarnessUpdateTarget),
  summary: Schema.Struct({
    ready: Schema.Number,
    current: Schema.Number,
    manual: Schema.Number,
    missing: Schema.Number,
  }),
})
export type HarnessUpdatePlan = typeof HarnessUpdatePlan.Type

export const HarnessUpdateOutcome = Schema.Struct({
  provider: VersionProvider,
  executable: Schema.String,
  state: Schema.Literals(['updated', 'already-current', 'failed', 'busy', 'cancelled', 'manual', 'missing']),
  fromVersion: Schema.NullOr(Schema.String),
  targetVersion: Schema.NullOr(Schema.String),
  /** The version the executable reports after the installer ran: what proves the update, not its exit code. */
  verifiedVersion: Schema.NullOr(Schema.String),
  exitCode: Schema.NullOr(Schema.Number),
  message: Schema.String,
  hint: Schema.String,
})
export type HarnessUpdateOutcome = typeof HarnessUpdateOutcome.Type

export const HarnessUpdateReport = Schema.Struct({
  planId: Schema.String,
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
  outcomes: Schema.Array(HarnessUpdateOutcome),
})
export type HarnessUpdateReport = typeof HarnessUpdateReport.Type

/** The inventory or the local installer could not answer; no side effect was attempted. */
export class HarnessUpdateUnavailable extends Schema.TaggedError<HarnessUpdateUnavailable>()('HarnessUpdateUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The machine changed between the preview and the update: the approved plan names a CLI, owner or target this install no
 * longer has. Nothing after the change was acted on, and the person previews again.
 */
export class HarnessUpdatePlanStale extends Schema.TaggedError<HarnessUpdatePlanStale>()('HarnessUpdatePlanStale', {
  planId: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

export const Providers = Schema.Array(VersionProvider)
