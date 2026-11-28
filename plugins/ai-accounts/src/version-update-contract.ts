import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { InstallOwner, VersionProvider } from './version-contract.ts'
import { RegistryVersion } from './version-registry.ts'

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
  /** The exact argv maocode runs: the resolved manager, fixed words, and one `package@version`. No shell, ever. */
  argv: Schema.Array(Schema.String),
  /** What running it changes on this machine, and what it does not. */
  effects: Schema.String,
  /** How to undo it, or that maocode will not. */
  rollback: Schema.String,
  /** The physical install an update locks: two CLIs from one npm prefix are never written at once. */
  lockKey: Schema.NullOr(Schema.String),
  /** The immutable decision, compared again just before the side effect: any change means reapproval. */
  fingerprint: Schema.String,
  /** One actionable sentence: the exact step a person runs, or why maocode refuses. */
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

const HarnessUpdateError = Schema.Union([HarnessUpdateUnavailable, HarnessUpdatePlanStale])

const Providers = Schema.Array(VersionProvider)

export const harnessUpdatePlan = defineOperation({
  id: 'harness.updatePlan',
  kind: 'query',
  description:
    'Preview updating the local harness CLIs: one row per CLI with the installer that owns it, the exact argv maocode would run, the version it targets and how to undo it. Changes nothing and installs nothing; a Nix- or manually-installed CLI is described, never modified. Pass the printed planId to harness.update.',
  input: Schema.Struct({
    providers: Schema.optionalKey(Providers).annotate({ description: 'Only these CLIs. Default: every CLI the inventory reports, missing ones included.' }),
    targetVersion: Schema.optionalKey(RegistryVersion).annotate({
      description: "The version to install, when the registry is not the answer (for example a specific prerelease). Default: the registry's latest.",
    }),
    refresh: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Allow a public registry lookup so a target version exists on the first run. Default: cached metadata only.',
    }),
  }),
  output: HarnessUpdatePlan,
  error: HarnessUpdateUnavailable,
})

/**
 * Plan and update in one call. A surface that already showed the person what an update does — the inbox card's Update
 * action, a panel's per-row button — has no planId to hand on, so this plans first and immediately runs the plan it
 * just made. The two-step `harness.updatePlan` then `harness.update` path stays the one a person reads before approving.
 */
export const harnessUpdateNow = defineOperation({
  id: 'harness.updateNow',
  kind: 'mutation',
  description:
    'Update the selected local harness CLIs in one call: plan, then run only the rows that plan marked ready, then re-read each executable to prove its version changed. Runs only when the user asked: it needs confirm:true and is the operation the Update action of a harness.update-available notification runs. A Nix- or manually-installed CLI is described, never modified.',
  input: Schema.Struct({
    confirm: Schema.Literal(true).annotate({ description: 'The person asked to update these CLIs, having been shown what it changes.' }),
    providers: Schema.optionalKey(Providers).annotate({ description: 'Only these CLIs. Default: every CLI the plan it makes reports.' }),
    targetVersion: Schema.optionalKey(RegistryVersion).annotate({
      description: "The version to install, when the registry is not the answer. Default: the registry's latest.",
    }),
    refresh: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Allow a public registry lookup, so the plan has a target version on its first run. Default: cached metadata only.',
    }),
  }),
  output: HarnessUpdateReport,
  error: HarnessUpdateError,
})

export const harnessUpdate = defineOperation({
  id: 'harness.update',
  kind: 'mutation',
  description:
    'Update the selected local harness CLIs through the installer that owns them, then re-read each executable to prove the version changed: an exit code alone is not success. Runs only when the user asked: it needs the planId `harness.updatePlan` printed and confirm:true, refuses a plan whose owner or target changed since, and never modifies a Nix store path or a manual install.',
  input: Schema.Struct({
    planId: Schema.String.annotate({ description: 'The planId `harness.updatePlan` printed for the changes the person approved.' }),
    confirm: Schema.Literal(true).annotate({ description: 'The person approved the exact changes that plan printed.' }),
    providers: Schema.optionalKey(Providers).annotate({
      description: 'Only these CLIs, as a subset of the approved plan. Default: every target the plan marked ready.',
    }),
  }),
  output: HarnessUpdateReport,
  error: HarnessUpdateError,
})
