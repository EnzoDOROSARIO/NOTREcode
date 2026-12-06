import { defineOperation } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'

/**
 * Leftover state an owner contributes per kind: `<kind>:<key>` names one item, and the owner is the plugin whose
 * operations list, inspect and remove it. Two operations, never one with a mode: `leftovers.scan` is a read (an agent
 * calling `leftovers.list` must never hit a mutation guard) and `leftovers.reap` is the write.
 */

/** `<kind>:<key>`, the kind being a short lowercase word a plugin contributes under (`run`, `artifact`, `jj-workspace`). */
export const LeftoverId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*:.+$/))
export type LeftoverId = typeof LeftoverId.Type

/**
 * Who started a thing an owner records, so a leftover can name its owner and say when that owner is gone: the thread
 * whose work it serves, the participant that asked for it, whether a test run started it, and when. Every field is
 * recorded where the thing is started, never guessed later: the owner is written by the plugin that creates the record
 * (a supervisor start, a thread workspace), and a record that predates ownership carries `owner: null`.
 */
export const LeftoverOwner = Schema.Struct({
  /** The thread whose work it serves; null when it serves no thread (an installation-wide daemon). */
  thread: Schema.NullOr(Schema.String),
  /** The participant that ordered it (a person, an agent, a bot), or null when the record names only its thread. */
  by: Schema.NullOr(Schema.Struct({ id: Schema.String, kind: Schema.String })),
  /** True when a test run started it: no person, agent or provider is waiting for it. */
  test: Schema.Boolean,
  /** The pid of the process that owns it (a test run, a person's CLI), or null when the owner is not a process. */
  pid: Schema.NullOr(Schema.Int),
  /** Epoch milliseconds the owner was recorded. */
  since: Schema.Int,
})
export type LeftoverOwner = typeof LeftoverOwner.Type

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
  /** Who started it, as the owner recorded it; null when the record predates ownership or names no owner. */
  owner: Schema.NullOr(LeftoverOwner),
  /**
   * True when the owner the record names is provably gone (its thread no longer exists or is archived, its pid is dead):
   * the leftover nobody will come back for, and the first thing to remove. `leftovers.list` judges it from
   * `leftovers.ownerGone`, so a scan answers `false` and a doubt is never reported as gone.
   */
  ownerGone: Schema.Boolean,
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

export const leftoverKinds = ['process', 'workspace', 'jj-workspace', 'run', 'artifact', 'owned', 'worker-run'] as const

/**
 * The read half of the seam. Each owner contributes an `impl` matched on the kind key and lists only its own leftover
 * state; the operation is internal (`@maocode` plugins call it, `leftovers.list` fans out over it).
 */
export const leftoversScan = defineOperation({
  id: 'leftovers.scan',
  kind: 'query',
  description:
    'Internal seam: lists the leftovers one kind of owner holds (processes, thread workspaces, parked runs, expired artifacts), narrowed by the same criteria leftovers.list passes. Owners contribute an implementation matched on the kind; leftovers.list fans out over the configured kinds. Read-only.',
  seam: true,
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
  seam: true,
  input: Schema.Struct({ kind: Schema.String, ids: Schema.Array(LeftoverId), ...Criteria.fields }),
  output: Schema.Array(Outcome),
  error: LeftoverFailure,
  matchKey: input => input.kind,
})

/**
 * The kinds of thing a starter records ownership of: a process, server, daemon or background job, a thread workspace or
 * scratch home, and — for a move — the port, route, spool handle and reservation it took, plus the wake reference that
 * kept the machine awake while it worked.
 */
export const ownedKinds = ['process', 'server', 'daemon', 'job', 'workspace', 'scratch', 'port', 'route', 'spool', 'reservation', 'wake'] as const

/** One row of the ownership ledger: what was started, by whom, and how removal can prove it is the same thing. */
export const OwnedRecord = Schema.Struct({
  /** `owned:<kind>/<key>`: the leftover id the preview shows and the removal takes. */
  id: LeftoverId,
  kind: Schema.Literals(ownedKinds),
  /** The owner's own identity: a process name, a workspace path, a scratch directory. */
  key: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  startedAt: Schema.Int,
  owner: LeftoverOwner,
  /**
   * The execution epoch that started it: `<worker>:<generation>` for work placed on a fleet worker, null for a starter
   * with no epoch (a local plugin). It is what tells an old owner's residue apart from the current owner's work.
   */
  epoch: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** The machine that holds it (a fleet worker id), null when it runs on this installation. */
  worker: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** The pid of the thing started, when it has one; null for a directory. */
  pid: Schema.NullOr(Schema.Int),
  /**
   * The command line recorded at start. Removal stops a pid only while the live command line still contains it, so a
   * pid the operating system handed to another program is never signalled.
   */
  command: Schema.NullOr(Schema.String),
  /** The directory it owns, when it has one. */
  path: Schema.NullOr(Schema.String),
  /** A marker file inside `path` holding this record's id; a folder without it is never deleted. */
  marker: Schema.NullOr(Schema.String),
})
export type OwnedRecord = typeof OwnedRecord.Type

/** What a caller says when it records ownership: the record's id and start time are the ledger's. */
export const OwnedInput = Schema.Struct({
  kind: Schema.Literals(ownedKinds),
  key: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1024)),
  title: Schema.String.check(Schema.isNonEmpty()),
  detail: Schema.String.check(Schema.isNonEmpty()),
  owner: LeftoverOwner,
  /** The epoch that started it, when the starter has one (`<worker>:<generation>`); a record needs no epoch. */
  epoch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The worker that holds it, when it is not this installation. */
  worker: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pid: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  command: Schema.optionalKey(Schema.NullOr(Schema.String)),
  path: Schema.optionalKey(Schema.NullOr(Schema.String)),
  marker: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type OwnedInput = typeof OwnedInput.Type

/**
 * Whether the owner of a record is gone. `unknown` is a doubt (no plugin can tell), and a doubt never lists a record as
 * a leftover: the ledger fails closed.
 */
export const OwnerState = Schema.Struct({
  state: Schema.Literals(['gone', 'live', 'unknown']),
  /** What the owner is and why it is gone, in a sentence the preview shows. */
  reason: Schema.String,
})
export type OwnerState = typeof OwnerState.Type

/**
 * The write half of the ledger: a starter records what it is about to leave running, under the owner that keeps it
 * alive. Idempotent per id, so restarting the same process name updates one row instead of growing the file.
 */
export const leftoversOwn = defineOperation({
  id: 'leftovers.own',
  kind: 'mutation',
  description:
    'Internal seam: records that the caller started something that outlives it (a process, a server, a daemon, a background job, a thread workspace, a scratch home) under the thread, run, test or person that owns it. leftovers.list shows it once that owner is gone, and leftovers.remove takes its id. Idempotent per id; runs only when the user asked.',
  seam: true,
  input: OwnedInput,
  output: OwnedRecord,
  error: LeftoverFailure,
})

/** The ledger row a stopped thing leaves: `removed: false` means no such id was recorded (already clean). */
export const leftoversDisown = defineOperation({
  id: 'leftovers.disown',
  kind: 'mutation',
  description:
    'Internal seam: drops one ownership record, because its owner stopped what it started. A missing id answers `removed: false` and changes nothing. A starter calls it when it stops something; runs only when the user asked.',
  seam: true,
  input: Schema.Struct({ id: LeftoverId }),
  output: Schema.Struct({ id: LeftoverId, removed: Schema.Boolean }),
  error: LeftoverFailure,
})

/**
 * The read half of the ledger: is the owner gone? An owner that names a thread is answered by the plugin that owns
 * threads; one that is only a pid (a test run, a person's CLI) is answered here by checking that pid. Keys are
 * `thread` and `pid`; a key nobody answers is `unknown`, and its records are never listed or removed.
 */
export const leftoversOwnerGone = defineOperation({
  id: 'leftovers.ownerGone',
  kind: 'query',
  description:
    'Internal seam: whether the owner recorded for a leftover is gone (an archived or purged thread, a dead test or CLI pid). Contributors match on `thread` or `pid`; an unanswered key is unknown, and its records stay. Read-only.',
  seam: true,
  input: LeftoverOwner,
  output: OwnerState,
  matchKey: input => (input.thread === null ? 'pid' : 'thread'),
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
    'What the installation no longer needs and can remove: orphaned processes, thread workspaces whose thread is archived or gone, parked runs, expired artifacts, and anything a starter recorded as owned whose owner is gone (a server, a daemon, a background job, a scratch home), with the kinds that could not be read. The preview `leftovers.remove` takes ids from: it re-scans, so an id that disappeared is refused. Read-only.',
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
