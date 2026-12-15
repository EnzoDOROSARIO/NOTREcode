/**
 * The duration history behind `tests.plan`: every `tests.run` records what each file cost and whether it passed, per
 * workspace, and the next plan packs its shards from those numbers instead of from the caller's guesses. Kept as one
 * JSON file next to the installation's data, capped at `keptRuns` runs, so a plan reads it without opening the
 * installation database (which the fleet plugin does not own).
 */

import { contribute } from '@notrecode/kernel/contribution'
import { invoke } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Option, Schema } from 'effect'
import { type TestResult, testsPlan, testsRun } from './contracts.ts'
import { PlacementPlanner } from './planner.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** One file's outcome in one recorded run: the duration the next plan packs from, and what it did. */
const RecordedFile = Schema.Struct({
  path: Schema.String,
  durationMs: Schema.Number,
  exitCode: Schema.Int,
})

/** One `tests.run`, as recorded: the workspace it ran in, when it ended, and every file it ran. */
const RecordedRun = Schema.Struct({
  workspace: Schema.String,
  at: Schema.Number,
  files: Schema.Array(RecordedFile),
})
type RecordedRun = typeof RecordedRun.Type

const TestHistoryFile = Schema.Struct({ runs: Schema.Array(RecordedRun) })

/** How many runs the store keeps: enough to weigh a recent duration above an old one, small enough to read per plan. */
const keptRuns = 20

/** The history answered to `tests.plan` and to a person asking what the planner knows. */
const TestHistoryEntry = Schema.Struct({
  /** Test file path relative to the workspace root. */
  file: Schema.String,
  /** What the file took the last time it ran there; the planner packs shards from it. */
  durationMs: Schema.Number,
  /** What that run's process exited with: 0 passed, anything else failed. */
  exitCode: Schema.Number,
  /** How many recorded runs cover this file: one is a sample, several are a trend. */
  runs: Schema.Int,
  /** When the newest of those runs ended. */
  lastAt: Schema.Number,
})
type TestHistoryEntry = typeof TestHistoryEntry.Type

const TestHistoryOutput = Schema.Struct({
  workspace: Schema.String,
  entries: Schema.Array(TestHistoryEntry),
  /** Recorded runs kept for this workspace, newest first: what the durations above are drawn from. */
  runs: Schema.Int,
  /** What the next `tests.plan` does with this: packs the longest first, or says it has nothing to pack from. */
  note: Schema.String,
})

const testsHistory = defineOperation({
  id: 'tests.history',
  kind: 'query',
  description:
    'What each test file in a workspace last took and whether it passed, as tests.run recorded it, longest first. tests.plan packs its shards from these durations; this query shows them, and says how many runs they come from.',
  input: Schema.Struct({
    workspace: Schema.optional(
      Schema.String.annotate({ description: "Workspace root the runs were recorded in. Default: the calling thread's `workspace.root`." }),
    ),
    file: Schema.optional(Schema.String.annotate({ description: 'Only this test file path, relative to the workspace root.' })),
    limit: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({ description: 'How many files to answer, longest first. Default 50.' }),
    ),
  }),
  output: TestHistoryOutput,
})

const decodeHistory = Schema.decodeUnknownOption(Schema.fromJsonString(TestHistoryFile))
const encodeHistory = Schema.encodeSync(Schema.fromJsonString(TestHistoryFile))

export interface TestHistoryStore {
  /** The JSON file the runs are kept in: `<directory>/test-history.json`. */
  readonly file: string
  /** Appends one run; a store that cannot be written (a read-only home, a full disk) never fails the test run it saw. */
  readonly record: (options: { readonly workspace: string; readonly at: number; readonly results: ReadonlyArray<TestResult> }) => Effect.Effect<void>
  /** The latest duration and outcome per file, longest first, filtered by file and capped by `limit`. */
  readonly list: (query: {
    readonly workspace: string
    readonly file?: string | undefined
    readonly limit: number
  }) => Effect.Effect<ReadonlyArray<TestHistoryEntry>>
  /** How many recorded runs this workspace has. */
  readonly runs: (workspace: string) => Effect.Effect<number>
  /** The latest duration per file, which is what a plan packs from. */
  readonly durations: (workspace: string) => Effect.Effect<ReadonlyMap<string, number>>
}

/** One file's newest reading, accumulated over the runs recorded for its workspace. */
interface Latest {
  readonly durationMs: number
  readonly exitCode: number
  readonly runs: number
  readonly lastAt: number
}

/**
 * The store over the platform `FileSystem`: one JSON file, read on every query and rewritten on every recorded run.
 * A missing or unreadable file is empty history, never an error: history is an optimization for the planner, so losing
 * it costs a worse split, not a failed run.
 */
const makeStore = Effect.fn('test history open')(function* (options: { readonly directory: string }) {
  const fs = yield* FileSystem.FileSystem
  const file = `${options.directory}/test-history.json`

  const read = (): Effect.Effect<ReadonlyArray<RecordedRun>> =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(file))) return []
      const decoded = decodeHistory(yield* fs.readFileString(file))

      return Option.isSome(decoded) ? decoded.value.runs : []
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<RecordedRun> => []))

  const runsOf = (workspace: string) => Effect.map(read(), runs => runs.filter(run => run.workspace === workspace))

  /** The newest reading per file: runs are stored oldest first, so a later run wins. */
  const latestOf = (workspace: string) =>
    Effect.map(runsOf(workspace), runs => {
      const latest = new Map<string, Latest>()
      for (const run of runs) {
        for (const recorded of run.files) {
          const previous = latest.get(recorded.path)
          latest.set(recorded.path, {
            durationMs: recorded.durationMs,
            exitCode: recorded.exitCode,
            runs: (previous?.runs ?? 0) + 1,
            lastAt: run.at,
          })
        }
      }
      return latest
    })

  return {
    file,
    record: (input: { readonly workspace: string; readonly at: number; readonly results: ReadonlyArray<TestResult> }) =>
      Effect.gen(function* () {
        const runs = yield* read()
        const next = [
          ...runs,
          {
            workspace: input.workspace,
            at: input.at,
            files: input.results.map(result => ({ path: result.path, durationMs: result.durationMs, exitCode: result.exitCode })),
          },
        ].slice(-keptRuns)
        yield* fs.makeDirectory(options.directory, { recursive: true })
        yield* fs.writeFileString(file, `${encodeHistory({ runs: next })}\n`)
      }).pipe(Effect.ignore),
    list: (query: { readonly workspace: string; readonly file?: string | undefined; readonly limit: number }) =>
      Effect.map(latestOf(query.workspace), latest =>
        [...latest]
          .map(([path, reading]) => ({ file: path, durationMs: reading.durationMs, exitCode: reading.exitCode, runs: reading.runs, lastAt: reading.lastAt }))
          .filter(entry => query.file === undefined || entry.file === query.file)
          .sort((left, right) => right.durationMs - left.durationMs || left.file.localeCompare(right.file))
          .slice(0, query.limit),
      ),
    runs: (workspace: string) => Effect.map(runsOf(workspace), runs => runs.length),
    durations: (workspace: string) => Effect.map(latestOf(workspace), latest => new Map([...latest].map(([path, reading]) => [path, reading.durationMs]))),
  } satisfies TestHistoryStore
})

/** The workspace a plan or a run belongs to: the one it names, else the calling thread's root (empty when there is none). */
const workspaceOf = (input: { readonly workspace?: string | undefined }) =>
  input.workspace === undefined
    ? invoke(workspaceRoot, {}).pipe(
        Effect.map(result => result.root),
        Effect.orElseSucceed(() => ''),
      )
    : Effect.succeed(input.workspace)

const durationHistory = 'duration-history'

/**
 * How the history reaches the operations: `tests.run` records each file's duration and outcome when it succeeds,
 * `tests.plan` fills its input from the recorded durations before any estimate, and its summary says how much of the
 * plan is measured. Registered next to `fleetPlugin` (the plugin's own file owns that list).
 */
const contributions = (store: TestHistoryStore) => [
  contribute(testsHistory).impl({
    name: 'store',
    strength: 'default',
    run: input =>
      Effect.gen(function* () {
        const workspace = yield* workspaceOf(input)
        const recorded = yield* store.durations(workspace)

        return {
          workspace,
          entries: yield* store.list({ workspace, file: input.file, limit: input.limit ?? 50 }),
          runs: yield* store.runs(workspace),
          // What the next plan does with this workspace's history, which is the question a person asks of it.
          note: PlacementPlanner.historyNote({ known: recorded.size, total: recorded.size }),
        }
      }),
  }),
  contribute(testsPlan).prepare({
    name: durationHistory,
    map: input =>
      Effect.gen(function* () {
        const durations = yield* store.durations(yield* workspaceOf(input))

        return {
          workspace: input.workspace,
          files: PlacementPlanner.applyHistory({ files: input.files, durations }).files,
          localSlots: input.localSlots,
          placement: input.placement,
        }
      }),
  }),
  contribute(testsPlan).finalize({
    name: durationHistory,
    map: (output, input) =>
      Effect.gen(function* () {
        const durations = yield* store.durations(yield* workspaceOf(input))

        const known = input.files.filter(file => durations.has(file.path)).length
        return { ...output, summary: `${output.summary}; ${PlacementPlanner.historyNote({ known, total: input.files.length })}` }
      }),
  }),
  contribute(testsRun).observe({
    name: durationHistory,
    tap: event =>
      event._tag !== 'Succeeded'
        ? Effect.void
        : Effect.gen(function* () {
            const workspace = yield* workspaceOf(event.input)
            // No thread root to attribute the run to: record nothing rather than a row nobody would read.
            if (workspace === '') return
            yield* store.record({ workspace, at: WallClock.currentTimeMillis(), results: event.output.results })
          }),
  }),
]

/**
 * The duration history as one seam, the way the planner is one: `query` is the `tests.history` operation, `open` is the
 * store over a directory, and `contributions` wires it into `tests.run` (record each file) and `tests.plan` (fill its
 * input, and say in its summary how much of it is measured).
 */
export class TestHistory {
  static readonly query = testsHistory
  static readonly open = makeStore
  static readonly contributions = contributions
}
