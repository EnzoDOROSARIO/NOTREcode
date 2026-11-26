import { defineOperation } from '@maocode/kernel'
import { Option, Schema } from 'effect'

/**
 * Leftover state an owner contributes per kind: `<kind>:<key>` names one item, and the owner is the plugin whose
 * operations list, inspect and remove it. Two operations, never one with a mode: `leftovers.scan` is a read (an agent
 * calling `leftovers.list` must never hit a mutation guard) and `leftovers.reap` is the write.
 */

/** `<kind>:<key>`, the kind being a short lowercase word a plugin contributes under (`run`, `artifact`, `jj-workspace`). */
export const LeftoverId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*:.+$/))
export type LeftoverId = typeof LeftoverId.Type

/** One thing an owner lists as no longer useful, with what removing it does and why it cannot be removed yet. */
export const Leftover = Schema.Struct({
  /** `<kind>:<key>`; the key is the owner's own identity (a run id, a workspace path, a process name). */
  id: LeftoverId,
  /** The kind an owner contributes under, the same key `leftovers.scan` dispatched on. */
  kind: Schema.String,
  title: Schema.String,
  /** What it is and what removing it does, in one sentence. */
  detail: Schema.String,
  /** Epoch milliseconds it became a leftover, or null when the owner has no age. */
  since: Schema.NullOr(Schema.Int),
  /** False with a `blocker`: the owner refuses to remove it until the blocker is resolved. */
  removable: Schema.Boolean,
  /** Why it cannot be removed, and what to do: listed, never removed. */
  blocker: Schema.NullOr(Schema.String),
})
export type Leftover = typeof Leftover.Type

/** What every scan narrows by: a grace period, and one project when the caller named one. */
export const Criteria = Schema.Struct({
  /** A leftover younger than this many days is left alone: the caller just stopped using it. */
  olderThanDays: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** The project to scan, or null for every project this installation knows. */
  project: Schema.NullOr(Schema.String),
})

/**
 * What an owner's scan or reap reports when its own operation failed: the seam carries one failure type, so
 * `leftovers.list` can name the kind that failed without hiding the others.
 */
export class LeftoverFailure extends Schema.TaggedError<LeftoverFailure>()('LeftoverFailure', {
  message: Schema.String,
  hint: Schema.optional(Schema.String),
}) {}

const FailureDetails = Schema.Struct({ message: Schema.String, hint: Schema.optionalKey(Schema.String) })
const decodeFailureDetails = Schema.decodeUnknownOption(FailureDetails)

/** The message and recovery hint of any failure, as a `LeftoverFailure` an owner's contribution may fail with. */
export const leftoverFailure = (error: unknown): LeftoverFailure => {
  const details = decodeFailureDetails(error)
  if (Option.isSome(details)) return new LeftoverFailure(details.value)
  return new LeftoverFailure({ message: error instanceof Error ? error.message : String(error) })
}

/** The outcome of asking to remove one id; `removed: false` always says why, and what to do next. */
export const Outcome = Schema.Struct({
  id: LeftoverId,
  removed: Schema.Boolean,
  message: Schema.String,
})
export type Outcome = typeof Outcome.Type

/** What `leftovers.list` says about one kind: `ok` listed it, `unavailable` has no owner, `failed` could not be read. */
export const KindState = Schema.Literals(['ok', 'unavailable', 'failed'])
export type KindState = typeof KindState.Type

export const leftoverKinds = ['process', 'workspace', 'jj-workspace', 'run', 'artifact'] as const

/**
 * The read half of the seam. Each owner contributes an `impl` matched on the kind key and lists only its own leftover
 * state; the operation is internal (`@maocode` plugins call it, `leftovers.list` fans out over it).
 */
export const leftoversScan = defineOperation({
  id: 'leftovers.scan',
  kind: 'query',
  description:
    'Internal seam: lists the leftovers one kind of owner holds (processes, thread workspaces, parked runs, expired artifacts), narrowed by the same criteria leftovers.list passes. Owners contribute an implementation matched on the kind; leftovers.list fans out over the configured kinds. Read-only.',
  input: Schema.Struct({ kind: Schema.String, ...Criteria.fields }),
  output: Schema.Array(Leftover),
  error: LeftoverFailure,
  matchKey: input => input.kind,
})

/**
 * The write half. An owner re-scans with the same criteria and removes only the ids that fresh scan still lists with
 * `removable: true`; a process is stopped through `processes.stop`, never by pid. Anything else is reported back, not
 * touched, so `leftovers.remove` can never be handed a guessed or stale id.
 */
export const leftoversReap = defineOperation({
  id: 'leftovers.reap',
  kind: 'mutation',
  description:
    'Internal seam: removes the ids of one leftover kind that a fresh scan with the same criteria still lists as removable. Every other id answers `{ removed: false, message }`; nothing is touched. Removal runs through each owner’s own operations (a process is stopped through processes.stop, never by pid). Runs only when the user asked.',
  input: Schema.Struct({ kind: Schema.String, ids: Schema.Array(LeftoverId), ...Criteria.fields }),
  output: Schema.Array(Outcome),
  error: LeftoverFailure,
  matchKey: input => input.kind,
})

/** What `leftovers.list` answers per configured kind, beside the items: one kind never hides the others. */
export const KindReport = Schema.Struct({
  kind: Schema.String,
  state: KindState,
  count: Schema.Int,
  /** Why the kind is unavailable or failed, in a sentence a caller can act on. */
  message: Schema.NullOr(Schema.String),
})
export type KindReport = typeof KindReport.Type

export const leftoversList = defineOperation({
  id: 'leftovers.list',
  kind: 'query',
  description:
    'What the installation no longer needs and can remove: orphaned processes, thread workspaces whose thread is archived or gone, parked runs and expired artifacts, with the kinds that could not be read. The preview `leftovers.remove` takes ids from: it re-scans, so an id that disappeared is refused. Read-only.',
  input: Schema.Struct({
    kinds: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ description: 'Only these kinds. Default: the configured ones.' }),
    olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'Grace period: younger leftovers are left alone. Default: the configured threshold (7 days).',
    }),
    project: Schema.optionalKey(Schema.String).annotate({ description: 'Only this project’s leftovers (its absolute path).' }),
  }),
  output: Schema.Struct({ items: Schema.Array(Leftover), kinds: Schema.Array(KindReport) }),
})

export const leftoversRemove = defineOperation({
  id: 'leftovers.remove',
  kind: 'mutation',
  description:
    'Removes leftovers listed by leftovers.list: cancels parked runs, stops orphaned processes through processes.stop (never by pid), deletes expired artifacts and removes thread workspaces whose thread is gone. Cannot be undone: requires confirm: true and runs only when the user asked. Only what a fresh leftovers.list shows is touched; every other id answers removed: false.',
  input: Schema.Struct({
    ids: Schema.Array(LeftoverId).check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({
      description: 'The ids leftovers.list returned.',
    }),
    confirm: Schema.Literal(true).annotate({ description: 'Must be true: this removes what the ids name.' }),
    olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
      description: 'The grace period the preview used. Default: the configured threshold.',
    }),
    project: Schema.optionalKey(Schema.String).annotate({ description: 'The project the preview was narrowed to, if any.' }),
  }),
  output: Schema.Struct({ outcomes: Schema.Array(Outcome) }),
})
