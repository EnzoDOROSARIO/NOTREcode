import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@maocode/host'
import { Config, Console, Effect, Layer, Path, Runtime, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Selection, select, TestSelectFailed } from '../../plugins/project-checks/src/test-select.ts'

/**
 * `node --run test:select [--base <rev>] [--json] [--run]`: the `unit` test files a change has to run, answered from
 * Vitest's record of what each file loaded. `--run` hands them to `vitest run`; a change no record can carry (a
 * toolchain file, a file added, deleted or renamed, a modified input no record names, no record) runs the whole `unit`
 * project instead, and a change that selects no file starts nothing at all.
 */

const usage = [
  'node tooling/test-select/main.ts [--base <rev>] [--json] [--run]',
  '',
  "`node --run test:select`: the unit test files this checkout's change has to run, from the record of what every test",
  'file loaded (`vitest.config.ts`, `experimental.recordDependencies`). `node --run test:record` writes that record by',
  'running the whole unit project.',
  '',
  '--base <rev>  the revision the change is read against (default: `@-` in a jj workspace, `HEAD` in a git checkout;',
  '              the environment variable MAOCODE_TEST_SELECT_BASE wins over that default)',
  '--json        print the selection as JSON instead of one line per test file',
  '--run         run what it selected with `vitest run`, which records the map again (or the whole unit project when it',
  '              selected a full run); no file selected starts no Vitest at all, and `0` exits mean that',
  '--help        print this',
  '',
  'A full run is the answer when the change touches a toolchain file (vitest.config.ts, a package.json, an added lockfile or',
  'a pnpm-lock.yaml edit that reaches Vitest, Vite, TypeScript or pnpm, pnpm-workspace.yaml, tsconfig*.json, .node-version,',
  'tooling/vitest/, or a module the record lists as the unit',
  "project's config or global-setup input), adds a file other than a unit test file, renames or deletes a file, modifies a",
  'file no record names as a module (a data file a test file reads at run time), or when this checkout has no record: no',
  'import graph can see those, so nothing may be carried. A unit test file the record does not know (an added one',
  'included) runs, and is listed as one without a record. Nothing to run is a different answer from a full run, and the',
  'two read differently below.',
].join('\n')

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

/** Built up flag by flag while the arguments are read, so its fields stay writable. */
interface Options {
  base?: string | undefined
  json: boolean
  run: boolean
  help: boolean
}

/** `--base <rev>`, `--base=<rev>`, `--json`, `--run`, `--help`; anything else is a usage error, never a silent default. */
const options = (args: ReadonlyArray<string>): Effect.Effect<Options, UsageError> =>
  Effect.gen(function* () {
    const parsed: Options = { json: false, run: false, help: false }
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index] ?? ''
      if (arg === '--base') {
        const value = args[index + 1]
        if (value === undefined) return yield* unknown('--base needs a revision')
        parsed.base = value
        index += 1
      } else if (arg.startsWith('--base=')) parsed.base = arg.slice('--base='.length)
      else if (arg === '--json') parsed.json = true
      else if (arg === '--run') parsed.run = true
      else if (arg === '--help') parsed.help = true
      else return yield* unknown(arg)
    }
    return parsed
  })

const unknown = (arg: string) =>
  new UsageError({
    message: `test-select: unknown argument \`${arg}\``,
    hint: 'Run `node --run test:select --help` for the three flags it takes: --base, --json and --run.',
  })
/** Why the whole project runs, in the user's words, and what to do about it. */
const reason = (selection: Extract<Selection, { _tag: 'Full' }>) => {
  switch (selection.reason) {
    case 'toolchain':
      return `${selection.paths.join(', ')} decides which files run, so nothing can be carried.`
    case 'added':
      return `${selection.paths.join(', ')} is new: no record can name a test file that loaded it.`
    case 'deleted':
      return `${selection.paths.join(', ')} is gone, and every record that read it is stale.`
    case 'unrecorded-input':
      return `${selection.paths.join(', ')} is not a module any record names, and a test file may read it without importing it.`
    case 'no-record':
      return 'this checkout has no record yet (node_modules/.vitest), so nothing can answer for it.'
  }
}

/**
 * What the answer adds beyond the record, in the words the `Selection` uses: a change that touches a contributed command
 * or a generated table selects the files that read it, and the line says so, because those files have no recorded edge
 * to the change and a reader would otherwise wonder why they are here.
 */
const added = (selection: Extract<Selection, { _tag: 'Selected' }>) =>
  selection.added === undefined || selection.added.length === 0 ? '' : `, added: ${selection.added.join(', ')}`

/** What a person reads, and what a `$(...)` in a shell can hand to `vitest`: one path per line. */
const summary = (selection: Selection) =>
  selection._tag === 'Full'
    ? [
        `test-select: the whole unit project runs — ${reason(selection)}`,
        selection.reason === 'no-record'
          ? 'Record the map once with `node --run test:record`, or run `node --run test:select --run`.'
          : 'Run the whole project: `node --run test:select --run`.',
      ].join('\n')
    : selection.files.length === 0
      ? [
          'test-select: nothing to run — the change touches no unit test file and no module one loaded.',
          'No Vitest process starts; a change that decides nothing is not the same answer as a full run.',
        ].join('\n')
      : [
          `test-select: ${String(selection.files.length)} unit test file(s) from the records (${String(selection.recorded)} recorded, ${String(selection.unrecorded.length)} without a record)${added(selection)}`,
          ...selection.files,
        ].join('\n')

/**
 * `vitest run` over what was selected, inheriting the terminal, so a reader sees the run itself: the selected files, or
 * the whole `unit` project for a full run. `--experimental.recordDependencies` is passed explicitly, because a run is
 * what refreshes the map the next selection reads — the checkout's config turning it on is a default, not a promise. A
 * selection with no file starts nothing: `vitest run` without a filter is the whole project, which is the one answer an
 * empty selection must never become.
 */
const run = (input: { readonly root: string; readonly selection: Selection }) =>
  Effect.gen(function* () {
    if (input.selection._tag === 'Selected' && input.selection.files.length === 0) return 0
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const files = input.selection._tag === 'Selected' ? [...input.selection.files] : []
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            'node',
            [path.join(input.root, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'unit', '--experimental.recordDependencies', ...files],
            { cwd: input.root, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
          ),
        )
        return Number(yield* handle.exitCode)
      }),
    )
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const flags = yield* options(yield* (yield* Stdio.Stdio).args)
  if (flags.help) return yield* Console.log(usage)
  const root = path.resolve(import.meta.dirname, '../..')
  // `@-` in a jj workspace, `HEAD` in a git checkout: `select` picks that default itself when `--base` names nothing.
  const base = flags.base ?? ((yield* Config.String('MAOCODE_TEST_SELECT_BASE').pipe(Config.withDefault(''))) || undefined)
  const answer = yield* select({ base, directory: root })
  yield* Console.log(flags.json ? JSON.stringify(answer.selection) : summary(answer.selection))
  if (flags.run) yield* (yield* Host).setExitCode(yield* run({ root: answer.root, selection: answer.selection }))
})

/** One line naming what went wrong, one naming the recovery; both errors report themselves, so the runtime prints once. */
const reported = (error: TestSelectFailed | UsageError) => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))

NodeRuntime.runMain(
  program.pipe(
    Effect.catchTag('TestSelectFailed', reported),
    Effect.catchTag('UsageError', reported),
    Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode)),
  ),
)
