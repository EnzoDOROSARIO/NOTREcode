import { Effect, FileSystem, Path } from 'effect'
import type { Selection } from '@notrecode/project-checks/contracts'
import { budgeted, TestShards } from '@notrecode/project-checks/test-budget'
import { select, TestSelectCore } from '@notrecode/project-checks/test-select'
import { type FileDurations, parseDurations } from './durations.ts'
import { RemoteTestFailure } from './failure.ts'

/**
 * The unit files a workspace's change needs, for `unit --changed` and for the preflight. `checks.select` answers from
 * the record; when it can only say "everything", the landing gate's own cut decides, minus the files nothing connects to
 * the change: the touched test files (a new one always), the tree guards, then the tests of a touched package and the
 * ones that import a changed module by name. The unit run on main after the push has the rest.
 */

/** The stack `node --run check` reads: everything since this workspace left main, committed or not. */
const stackBase = 'fork_point(@ | main@origin)'

/** The landing gate's own numbers (`LAND_TEST_BUDGET`, `LAND_FILE_MAX`, `LAND_FILE_OVERHEAD` in land-git.sh): recorded seconds. */
const gateBudget = { budgetSeconds: 900, maxFileSeconds: 90, fileOverheadSeconds: 1 }
/** What a file without a recorded time counts, as `test:select` counts it. */
const unknownSeconds = 3

/**
 * The most unit files one `--changed` sends: four runs of 150, and more unrecorded files than that is a record that
 * cannot answer. A judgement: a planted file once queued the whole project, 22 runs, on a shared host (2026-12-23), while
 * the 40 changes landed before that day each need 66 to 292 files with no record at all.
 */
const mostFiles = 600

/** `files` ran out of everything the selection could not rule out: the line that ends the verdict. */
const leftLine = (input: { readonly run: number; readonly left: number; readonly why: string }) =>
  `Narrowed: ${String(input.run)} unit files in this run, ${String(input.left)} left to the unit run on main after the push. Why: ${input.why}`

interface Asked<E, R> {
  readonly selection: Selection
  readonly changed: ReadonlyArray<string>
  /** Every unit file of the checkout, read only when the record cannot answer. */
  readonly universe: Effect.Effect<ReadonlyArray<string>, E, R>
  readonly durations: FileDurations
  readonly text: (file: string) => Effect.Effect<string>
  /** What a selection past the ceiling becomes: a refusal that says what to run, or the gate's cut (the preflight). */
  readonly over: 'refuse' | 'cut'
}

/** The gate's cut of a selection, and the line that says what it left out. `connected` files run whatever the cut says. */
const cut = Effect.fn('remote tests cut')(function* (input: {
  readonly asked: Pick<Asked<never, never>, 'changed' | 'durations' | 'text'>
  readonly selection: Extract<Selection, { _tag: 'Selected' }>
  readonly connected: ReadonlyArray<string>
  readonly deferOthers: boolean
  readonly why: string
}) {
  const answer = yield* budgeted({
    ...gateBudget,
    selection: input.selection,
    changed: input.asked.changed,
    durations: { seconds: new Map(Object.entries(input.asked.durations)), unknownSeconds },
    deferOthers: input.deferOthers,
    text: input.asked.text,
  })
  const files = [...new Set([...answer.files, ...input.connected])].sort()
  const left = new Set([...input.selection.files, ...files]).size - files.length

  return { files, left: left === 0 ? undefined : leftLine({ run: files.length, left, why: input.why }) }
})

/** The files an answer of `checks.select` stands for. */
const filesFor = Effect.fn('remote tests files for')(function* <E, R>(asked: Asked<E, R>) {
  const { selection } = asked
  if (selection._tag === 'Full') {
    const paths = [...selection.paths.slice(0, 3), ...(selection.paths.length > 3 ? [`${String(selection.paths.length - 3)} more`] : [])]

    return yield* cut({
      asked,
      selection: TestShards.boundedFrom({ refused: selection, universe: yield* asked.universe }),
      connected: [],
      deferOthers: true,
      why: TestSelectCore.fullReason({ ...selection, paths }),
    })
  }
  // A workspace that ran a few files has a record of those alone, and the selector then takes every other file.
  if (selection.unrecorded.length > mostFiles) {
    const unrecorded = new Set(selection.unrecorded)

    return yield* cut({
      asked,
      selection: { ...selection, recorded: selection.files.length, unrecorded: [] },
      connected: selection.files.filter(file => !unrecorded.has(file)),
      deferOthers: true,
      why: `this workspace has no record of ${String(unrecorded.size)} unit files (node_modules/.vitest), so nothing can tell whether the change reaches them.`,
    })
  }
  if (selection.files.length <= mostFiles) return { files: selection.files, left: undefined }
  const reaches = `the change reaches ${String(selection.files.length)} unit files, over the ${String(mostFiles)} one --changed run sends`
  if (asked.over === 'refuse')
    return yield* new RemoteTestFailure({
      message: reaches,
      hint: 'Name the ones that matter: `node --run test:remote -- unit <test files>` (`node --run test:select` lists them all). The landing gate picks its own.',
    })

  return yield* cut({ asked, selection, connected: [], deferOthers: false, why: `${reaches}.` })
})

/** Asks `checks.select` for the workspace at `root`, the same selector the landing's affected gate asks. */
const changedFiles = Effect.fn('remote tests changed files')(function* (input: { readonly root: string; readonly over: 'refuse' | 'cut' }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = (file: string) => fs.readFileString(path.join(input.root, file)).pipe(Effect.orElseSucceed(() => ''))
  const answer = yield* select({ directory: input.root, base: stackBase })

  return yield* filesFor({
    selection: answer.selection,
    changed: answer.changed,
    universe: TestSelectCore.unitFiles(input.root),
    durations: parseDurations({ text: yield* read('node_modules/.vitest/results.json'), project: 'unit' }),
    text: read,
    over: input.over,
  })
})

export const ChangedFiles = { of: changedFiles, filesFor, mostFiles }
