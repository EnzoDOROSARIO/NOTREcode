#!/usr/bin/env node
/**
 * Which native thread workspaces a person may retire, judged from readings someone already took.
 *
 * The shell fleet answered this from what it could see cheaply: a branch existed on `origin`, the folder had been quiet
 * for a while, so `gc-remote.sh` swept it. Both signals lied. A `landed` queue entry records a landing attempt, not a
 * publication — `phases.push` is a duration and says so in its own contract — and a quiet folder still holds what `jj`
 * ignores. An idle, apparently published workspace is therefore a *suggestion*, never an authorization.
 *
 * This tool takes the five readings the seam names, as typed data an operator wrote down from the operations that own
 * them, and reports one verdict:
 *
 * - the queue entry the work landed by (`integrations.list`), settled `landed`, never parked or conflicted;
 * - the commit its gate ran on (`checks.get`'s receipt `revision`) next to the commit the queue reported it pushed — the
 *   two have to be the same commit, or nothing names what reached the remote;
 * - the ancestry read on the host that owns the authoritative origin, for the ref the project lands onto: a branch that
 *   merely exists, a local bookmark or a worker's copy is not a publication;
 * - the entry's run (`runs.get`) and the thread's holds (`threads.archiveHolds`): a run still driving the thread may
 *   still write in the folder, and a hold is the product saying the thread is unfinished;
 * - the workspace inventory (`workspaces.status`) plus the ignored-file walk `jj-leftovers.ts` already does: clean,
 *   unconflicted, no untracked file, and — because `jj` never records them — no ignored file either.
 *
 * Every reading must agree before the workspace is eligible, and it has to have been idle for at least
 * {@link minIdleMillis}. Anything else keeps the folder and names the reading that disagreed plus how to settle it.
 *
 * It prints thread ids and evidence, never a shell command: retention is an operator procedure, and the removal stays
 * `workspaces.remove` with its own `confirm` — which refuses a workspace that still holds unintegrated changes — run by a
 * person after they recheck the folder. Nothing here removes, moves, signals or spends: it reads one file and answers.
 *
 * Usage: node tooling/fleet-lead/retention-preview.ts <observations.json>
 * Exit codes: 0 a report was printed (either verdict), 1 unexpected, 2 usage, 3 the file is not an observation.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Cause, Console, Effect, Exit, FileSystem, Option, Schema, Stdio } from 'effect'
// The products' own contracts, read from their sources: a field they add is a field this tool decodes.
import { IntegrationEntry } from '../../plugins/integration-queue/src/contracts.ts'
import { RunState } from '../../plugins/runs/src/contracts.ts'
import { ArchiveHold } from '../../plugins/threads/src/contracts.ts'

/** A full git commit id: what a gate receipt, a landing and an ancestry reading all name. */
const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u), Schema.isMaxLength(40))

const Millis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** How long a workspace has to have been untouched before it is even a candidate. */
export const minIdleMillis = 30 * 60 * 1000

/**
 * One candidate and the readings behind it. Every field is a projection of a query the operator ran, bounded so a
 * report stays readable and no input can make this tool loop.
 */
export const RetentionObservation = Schema.Struct({
  version: Schema.Literal(1),
  /** The `integrations.list` row the work was landed by. */
  entry: IntegrationEntry,
  /**
   * What was checked and what the queue says it pushed. `source` is the revision the entry's gate receipt ran on; a
   * receipt on another tree means nobody checked what the landing published.
   */
  publish: Schema.Struct({ source: Commit, reported: Commit }),
  /**
   * The ancestry, read on the host that owns the authoritative origin for this project. A reading taken anywhere else
   * is a copy of a ref, never proof of a publication.
   */
  origin: Schema.Struct({
    host: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    authoritativeHost: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    /** The ref the reading was about, as the project names it: `origin/main`. */
    ref: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    /** Whether `publish.reported` is an ancestor of that ref's tip. */
    ancestor: Schema.Boolean,
  }),
  /** The run the entry recorded, as `runs.get` encodes it. */
  run: Schema.Struct({ runId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)), threadId: Schema.NullOr(Schema.String), state: RunState }),
  /** The native workspace recorded for the thread, as `workspaces.get`/`workspaces.list` encodes it. */
  workspace: Schema.Struct({
    thread: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  /** What the thread still holds, as `threads.archiveHolds` reports it: a review, an unlanded snapshot, an open goal. */
  holds: Schema.Array(ArchiveHold).check(Schema.isMaxLength(32)),
  /**
   * The inventory read fresh in the folder: `workspaces.status` for the cleanliness, `jj-leftovers.ts`'s walk for the
   * ignored files `jj` never records.
   */
  inventory: Schema.Struct({
    clean: Schema.Boolean,
    conflicted: Schema.Boolean,
    untracked: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(2_000)),
    ignored: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(Schema.isMaxLength(2_000)),
    /** The last activity recorded for the workspace (a run step, a message or a commit), in epoch millis. */
    lastActivityAt: Millis,
  }),
  /** When those readings were taken: eligibility is judged against this, never against a wall clock in this tool. */
  observedAt: Millis,
})
export type RetentionObservation = typeof RetentionObservation.Type

/** The reading that kept a workspace. One per reason a folder stays, so a script can branch without reading prose. */
const RetentionKeepReason = Schema.Literals([
  /** The entry has not settled `landed`. */
  'entry-not-landed',
  /** The entry parked in one of its phases, so its push was never proven. */
  'entry-parked',
  /** The entry's rebase left conflicted revisions: it never reached a landing. */
  'entry-conflicted',
  /** The entry names no gate receipt: no check ran on the tree it published. */
  'no-gate-receipt',
  /** The folder belongs to a thread other than the one the entry landed. */
  'not-native-thread',
  /** The checked source is not the commit the queue says it pushed. */
  'publish-disagrees',
  /** The ancestry was read on a host that does not own the authoritative origin. */
  'unknown-host',
  /** The authoritative origin does not carry the published commit. */
  'unverified-push',
  /** The landing run has not settled. */
  'run-active',
  /** The run belongs to another thread. */
  'run-not-native',
  /** `threads.archiveHolds` reports unfinished work on the thread. */
  'held',
  /** The working copy is conflicted. */
  'work-conflicted',
  /** Files `jj` does not track: deleting the folder would lose them. */
  'untracked-files',
  /** Files `jj` ignores, which it never records either: deleting the folder would lose them. */
  'ignored-files',
  /** The working copy is not clean for a reason the inventory did not name. */
  'work-dirty',
  /** The workspace moved inside the idle window, or its last activity is in the future. */
  'recent-activity',
])
type RetentionKeepReason = typeof RetentionKeepReason.Type

/**
 * What the tool prints: the verdict, the thread and folder a person acts on, the commit every reading agreed on (null
 * when none did), and — for a keep — the reason plus the one next step.
 */
export const RetentionReport = Schema.Struct({
  version: Schema.Literal(1),
  verdict: Schema.Literals(['retire', 'keep']),
  thread: Schema.String,
  workspace: Schema.Struct({ name: Schema.String, path: Schema.String }),
  published: Schema.NullOr(Commit),
  idleMinutes: Schema.Int,
  reason: Schema.NullOr(RetentionKeepReason),
  detail: Schema.String,
  hint: Schema.NullOr(Schema.String),
})
export type RetentionReport = typeof RetentionReport.Type

/** Up to five of the listed paths, the rest counted: a report stays readable. */
const namedFiles = (files: ReadonlyArray<string>) => {
  const shown = files.slice(0, 5).join(', ')
  return files.length > 5 ? `${shown} and ${files.length - 5} more` : shown
}

/**
 * The verdict for one candidate: `retire` only when every reading agrees, `keep` with the first disagreement otherwise.
 * Pure, so the same observation always answers the same way — the tool takes no clock, no filesystem and no kernel.
 */
export const retentionOf = (observation: RetentionObservation): RetentionReport => {
  const { entry, publish, origin, run, workspace, holds, inventory } = observation
  const idleMillis = observation.observedAt - inventory.lastActivityAt
  const idleMinutes = Math.floor(idleMillis / 60_000)

  const decided = (
    verdict: 'retire' | 'keep',
    input: { readonly reason: RetentionKeepReason | null; readonly published: string | null; readonly detail: string; readonly hint: string | null },
  ): RetentionReport => ({
    version: 1,
    verdict,
    thread: workspace.thread,
    workspace: { name: workspace.name, path: workspace.path },
    published: input.published,
    idleMinutes,
    reason: input.reason,
    detail: input.detail,
    hint: input.hint,
  })

  /** A keep always names the folder a person rechecks, so every reading is read against the same path. */
  const keep = (reason: RetentionKeepReason, says: string, hint: string): RetentionReport =>
    decided('keep', { reason, published: null, detail: `${workspace.path}: ${says}`, hint })

  if (entry.status !== 'landed')
    return keep(
      'entry-not-landed',
      `the queue entry ${entry.id} settled ${entry.status}, not landed, so nothing here is published`,
      'Keep this workspace: read the entry’s note with integrations.list, and retire the folder only after an entry lands the work it holds.',
    )
  if (entry.phases?.parkedIn !== undefined)
    return keep(
      'entry-parked',
      `the queue entry ${entry.id} parked in its ${entry.phases.parkedIn} phase, so its push was never proven`,
      'Fix what the entry names (its note says which phase stopped) and enqueue the thread again: this folder is not retirement material yet.',
    )
  if (entry.conflicts.length > 0)
    return keep(
      'entry-conflicted',
      `the queue entry ${entry.id} left ${entry.conflicts.length} conflicted revision(s): the rebase never reached a landing`,
      'Resolve the conflicts in the thread workspace, enqueue it again with integrations.enqueue, then read the entry it settles.',
    )
  if (entry.checkRunId === null)
    return keep(
      'no-gate-receipt',
      `the queue entry ${entry.id} names no gate receipt, so no check ran on the tree it published`,
      'Retire only work a gate checked: enqueue the thread with integrations.enqueue, which runs the project checks, and read the entry it settles.',
    )
  if (workspace.thread !== entry.thread)
    return keep(
      'not-native-thread',
      `the folder belongs to thread ${workspace.thread}, not the landed thread ${entry.thread}`,
      'Read the workspace of the thread the entry landed (workspaces.list names it): a folder another thread owns is never this landing’s to retire.',
    )
  if (publish.source !== publish.reported)
    return keep(
      'publish-disagrees',
      `the gate ran on ${publish.source} but the queue reports pushing ${publish.reported}, so nothing names what reached the remote`,
      'Read the entry’s receipt (checks.get) and the thread’s revision (workspaces.revision) again: a commit no gate checked is not retirement material.',
    )
  if (origin.host !== origin.authoritativeHost)
    return keep(
      'unknown-host',
      `the ancestry was read on ${origin.host}, which does not own the authoritative origin of this project`,
      `Read ${origin.ref} on the host that owns the origin and pass that reading: a worker’s copy of a ref is never proof of a publication.`,
    )
  if (!origin.ancestor)
    return keep(
      'unverified-push',
      `${origin.ref} does not carry ${publish.reported} as an ancestor`,
      `A local bookmark or an existing branch name is not a publication: keep the folder until ${origin.ref} carries the commit, then read it again.`,
    )
  if (run.state !== 'completed')
    return keep(
      'run-active',
      `the landing run ${run.runId} is ${run.state}, not settled`,
      'Wait for the run to settle (runs.get) and read the entry again: a run still driving the thread may still write in this folder.',
    )
  if (run.threadId !== workspace.thread)
    return keep(
      'run-not-native',
      `the run ${run.runId} belongs to thread ${run.threadId ?? 'none'}, not ${workspace.thread}`,
      'Pass the run the entry records (integrations.list names its runId): another thread’s run says nothing about this folder.',
    )
  const [firstHold] = holds
  if (firstHold !== undefined)
    return keep('held', `the thread still holds unfinished work: ${holds.map(hold => hold.by).join(', ')}`, `Release the hold first: ${firstHold.hint}`)
  if (inventory.conflicted)
    return keep(
      'work-conflicted',
      'the working copy is conflicted',
      'Resolve the conflicts (`jj status` names the files) or abandon them, then read the inventory again before retiring anything.',
    )
  if (inventory.untracked.length > 0)
    return keep(
      'untracked-files',
      `it holds ${inventory.untracked.length} file(s) \`jj\` does not track: ${namedFiles(inventory.untracked)}`,
      'Move or commit them, then read the inventory again: deleting the folder would lose them.',
    )
  if (inventory.ignored.length > 0)
    return keep(
      'ignored-files',
      `it holds ${inventory.ignored.length} ignored file(s) \`jj\` never records: ${namedFiles(inventory.ignored)}`,
      'Move or delete the ignored files, then read the inventory again (leftovers.list reports the same walk).',
    )
  if (!inventory.clean)
    return keep(
      'work-dirty',
      'its working copy is not clean',
      'Read it again with workspaces.status once the changes settle: a dirty folder is never retirement material.',
    )
  if (idleMillis < minIdleMillis)
    return keep(
      'recent-activity',
      `its last activity is ${idleMinutes} minute(s) old, inside the ${minIdleMillis / 60_000}-minute window`,
      'Retirement is at least half an hour of silence: read the workspace again later, and never infer an authorization from its age.',
    )
  return decided('retire', {
    reason: null,
    published: publish.reported,
    detail: `${workspace.path}: thread ${workspace.thread} published ${publish.reported}, which ${origin.ref} carries as an ancestor (read on ${origin.host}); the folder is clean and has been idle for ${idleMinutes} minutes.`,
    hint: `Recheck it once with workspaces.status on thread ${workspace.thread} before anything removes it: this report is a suggestion, and anything that read did not see keeps the folder.`,
  })
}

class RetentionRefused extends Schema.TaggedError<RetentionRefused>()('RetentionRefused', {
  code: Schema.Int,
  message: Schema.String,
  hint: Schema.String,
}) {}

const notAnObservation = (message: string, hint: string) => new RetentionRefused({ code: 3, message, hint })

const codeOf = (error: unknown) => (error instanceof RetentionRefused ? error.code : 1)

const usage = `retention-preview — which native thread workspaces a person may retire, and which ones to keep.

Usage:
  node tooling/fleet-lead/retention-preview.ts <observations.json>

The input is one JSON object: { version: 1, entry, publish: { source, reported }, origin: { host, authoritativeHost, ref,
ancestor }, run: { runId, threadId, state }, workspace: { thread, name, path }, holds, inventory: { clean, conflicted,
untracked, ignored, lastActivityAt }, observedAt } — the integrations.list entry the work landed by, the commit its gate
receipt ran on next to the commit the queue reported pushing, the ancestry read on the host that owns the origin, the
runs.get run, the threads.archiveHolds holds, and workspaces.status plus the ignored-file walk, all read fresh.

It prints one line: { version: 1, verdict: "retire" | "keep", thread, workspace: { name, path }, published, idleMinutes,
reason, detail, hint }. \`retire\` only when every reading agrees and the folder has been idle for at least 30 minutes;
otherwise \`keep\` with the reading that disagreed and the one step that settles it.

It reads one file and mutates nothing: no removal, no signal, no push. Removing a retired workspace stays a person's
call, through workspaces.remove with its own confirmation and never \`force\`, after they recheck the folder.
Exit codes: 0 a report was printed, 1 unexpected, 2 usage, 3 the file is not an observation.`

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  if (args.includes('--help') || args.includes('-h')) return yield* Console.log(usage)
  const [file, ...extra] = args
  if (file === undefined || extra.length > 0) return yield* Effect.fail(new RetentionRefused({ code: 2, message: 'Invalid arguments.', hint: usage }))
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.catchTag('PlatformError', cause =>
        Effect.fail(notAnObservation(`No observation file at ${file}: ${cause.message}`, 'Write the readings as one JSON object and pass its path.')),
      ),
    )
  const observation = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RetentionObservation))(text).pipe(
    Effect.mapError(error =>
      notAnObservation(
        `The file at ${file} is not a retention observation: ${error.message}`,
        'Pass one JSON object with the entry, the published and checked commits, the ancestry reading, the run, the workspace, the holds and the inventory.',
      ),
    ),
  )
  const report = retentionOf(observation)
  // The printed shape is proved, never assumed: a report this tool cannot describe is a bug here.
  const proved = yield* Schema.decodeUnknownEffect(RetentionReport)(report).pipe(
    Effect.mapError(
      error =>
        new RetentionRefused({
          code: 1,
          message: `The report is not a RetentionReport: ${error.message}`,
          hint: 'This is a bug in the tool: report it with the observation file it read.',
        }),
    ),
  )
  return yield* Console.log(JSON.stringify(proved))
})

/** Importing this module is free: it is a command only when it is the process's own entry (`node tooling/...`). */
if (import.meta.main)
  NodeRuntime.runMain(
    program.pipe(
      Effect.tapError(error => {
        if (error instanceof RetentionRefused) {
          return Console.error(
            error.code === 2 ? `retention-preview: ${error.message}\n${error.hint}` : `retention-preview: ${error.message}\nhint: ${error.hint}`,
          )
        }
        return Console.error(`retention-preview: ${String(error)}`)
      }),
      Effect.provide(NodeServices.layer),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit, onExit) => {
        if (Exit.isSuccess(exit)) {
          onExit(0)
          return
        }
        onExit(codeOf(Option.getOrUndefined(Cause.findErrorOption(exit.cause))))
      },
    },
  )
