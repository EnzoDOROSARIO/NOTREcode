import { Duration, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Which `unit` test files a change has to run, answered from Vitest's own record of the modules every test file loaded
 * (`experimental.recordDependencies`, on in `vitest.config.ts`) and refused when the record cannot carry the answer.
 *
 * Why the record: [bench/test-select](../../bench/test-select/README.md) planted a regression in ten real commits and
 * scored five selectors against single-file-verified ground truth. Vitest's record caught all 8 catchable bugs with no
 * false-safe, picked a median of 116 files against the static walk's 296, and answered in under a second. The static walk
 * and `@astahmer/module-graph` added nothing over it, so this tool adds only the cases Vitest cannot see: a toolchain file
 * that decides which files run, a file added or deleted, and no record at all.
 *
 * Two things this tool does that a bare `vitest list --changed <base>` cannot:
 *
 * 1. **It reads the change from jj.** Vitest's default `git` provider runs `git diff` in the working copy, which a jj
 *    workspace does not have (`VITEST_GIT_COMMAND_FAILED`), so the change comes from `jj diff --summary --from <base>`
 *    (`git diff --name-status` and `git ls-files --others` when the checkout has no `.jj`).
 * 2. **It asks Vitest for the record answer, not the git answer.** `--sinceLastRun` compares the record against the files
 *    of the checkout that wrote it, which is the only comparison a jj workspace can make: the record lives in that
 *    checkout's own `node_modules/.vitest`, so it is per checkout by construction.
 */

/** The cache directory `vitest.config.ts` pins, and the record inside it: `<cacheDir>/vitest/<hash>/dependencies.json`. */
const cacheDir = 'node_modules/.vitest'
const recordFile = 'dependencies.json'

/** The only project the record can answer for: a `system` file spawns processes, and no record sees what a child loaded. */
const project = 'unit'

/** The record's shape, as much as this tool reads: which test files the last run recorded, per project. */
const Records = Schema.Struct({
  projects: Schema.Record(Schema.String, Schema.Struct({ files: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) })),
})

/** `vitest list --filesOnly --json=<file>`: one row per test file. */
const ListedFile = Schema.Struct({ file: Schema.String, projectName: Schema.String })

/** A changed path and the VCS status letter: `A` added, `D` deleted, `M` modified, `R` renamed. */
interface Change {
  readonly path: string
  readonly status: string
}

/**
 * Which test files a change has to run, or why the records cannot answer it.
 *
 * `Selected.files` are the files to run; `recorded` counts the ones the record knows, and `unrecorded` names the ones
 * that run only because no record exists for them (Vitest's own rule: a test file without a record always runs).
 * `Full` names why the answer is the whole `unit` project, and the paths that decided it.
 */
export const Selection = Schema.Union([
  Schema.TaggedStruct('Selected', {
    files: Schema.Array(Schema.String),
    recorded: Schema.Number,
    unrecorded: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct('Full', {
    reason: Schema.Literals(['toolchain', 'added', 'deleted', 'no-record']),
    paths: Schema.Array(Schema.String),
  }),
])
export type Selection = typeof Selection.Type

/** The selector could not read the change, the record or Vitest's answer: the caller must run the whole project. */
export class TestSelectFailed extends Schema.TaggedError<TestSelectFailed>()('TestSelectFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/** One child process, bounded by a timeout; a timeout kills it and reports `timedOut`, never a code of 0. */
const runCommand = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const run = Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 'unbounded',
      })
      const finished = yield* run.pipe(Effect.timeoutOption(input.timeout))
      return yield* Option.match(finished, {
        onNone: (): Effect.Effect<CommandResult> => Effect.succeed({ code: -1, stdout: '', stderr: '', timedOut: true }),
        onSome: ([code, stdout, stderr]) => Effect.succeed({ code: Number(code), stdout, stderr, timedOut: false }),
      })
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error =>
      Effect.fail(
        new TestSelectFailed({
          message: `Could not start \`${input.command}\`: ${error.message}`,
          hint: 'Check that the tool is installed and on PATH, then run `node --run test:select` again.',
        }),
      ),
    ),
  )

/** `R {old => new}` when the paths share a prefix, `R old => new` when they do not. */
const renameTarget = (named: string) => {
  const braces = /\{(.*) => (.*)\}/.exec(named)
  if (braces !== null) return named.replace(braces[0], braces[2] ?? '')
  const arrow = named.indexOf(' => ')
  return arrow === -1 ? named : named.slice(arrow + 4)
}

/**
 * The status letters one command printed. jj `--summary` and git `--name-status` agree on the letter (`M`, `A`, `D`,
 * `R`) and differ only in the separator, so one parser reads both.
 */
const parse = (output: string): ReadonlyArray<Change> =>
  output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .flatMap(line => {
      const [code = '', ...rest] = line.split(/[\s\t]+/)
      const status = code.charAt(0)
      const named = rest.join(' ')
      if (named === '' || !'AMDR'.includes(status)) return []
      // A rename names two paths: the new one is what the change added to the tree.
      return [{ path: status === 'R' ? renameTarget(named) : named, status }]
    })

/**
 * The files a change touched, as the VCS names them. The status letter is what the added/deleted rule needs, which is
 * why this reads jj's `--summary` rather than `--name-only`: the same one process, with the letter in front of the path.
 */
const changed = (input: { readonly cwd: string; readonly base: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const commands: ReadonlyArray<ReadonlyArray<string>> = (yield* fs.exists(path.join(input.cwd, '.jj')))
      ? [['jj', 'diff', '--summary', '--from', input.base]]
      : [
          ['git', 'diff', '--name-status', input.base],
          // A file the change created is in no commit yet: `git diff` cannot see it, and it forces a full run.
          ['git', 'ls-files', '--others', '--exclude-standard'],
        ]
    const changes: Array<Change> = []
    for (const [command = '', ...args] of commands) {
      const result = yield* runCommand({ command, args, cwd: input.cwd, timeout: '60 seconds' })
      const spelled = [command, ...args].join(' ')
      if (result.code !== 0 || result.timedOut)
        return yield* new TestSelectFailed({
          message: `\`${spelled}\` could not name the change: ${result.stderr.trim() || `exit ${result.code}`}`,
          hint: `Run \`${spelled}\` in this checkout; \`--base\` must name a revision the VCS knows (for example \`@-\`, \`origin/main\` or \`HEAD\`).`,
        })
      changes.push(...parse(result.stdout))
    }
    return changes
  })

/**
 * Whether a file decides which files run, or what a test file loads, rather than being loaded by one: editing it forces
 * the whole project. The list is the recipe's — the lockfile, a manifest, the TypeScript and Node version pins, the
 * runner config and the vitest tooling. Growing it costs precision, never correctness.
 */
const toolchain = (path: string): boolean =>
  path === 'vitest.config.ts' ||
  path === 'pnpm-lock.yaml' ||
  path === 'pnpm-workspace.yaml' ||
  path === '.node-version' ||
  path === 'package.json' ||
  path.endsWith('/package.json') ||
  /(^|\/)tsconfig[^/]*\.json$/.test(path) ||
  path.startsWith('tooling/vitest/')

/** The test files every record in the pinned cache directory names, or `none` when the cache holds no record. */
const recordedFiles = (cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(cwd, cacheDir, 'vitest')
    const entries = yield* Effect.option(fs.readDirectory(directory))
    if (Option.isNone(entries)) return Option.none<ReadonlySet<string>>()
    const files = new Set<string>()
    for (const entry of entries.value) {
      const text = yield* Effect.option(fs.readFileString(path.join(directory, entry, recordFile)))
      if (Option.isNone(text)) continue
      const record = yield* Effect.option(Schema.decodeUnknownEffect(Schema.fromJsonString(Records))(text.value))
      if (Option.isNone(record)) continue
      const recorded = record.value.projects[project]?.files
      if (recorded === undefined) continue
      for (const file of Object.keys(recorded)) files.add(file)
    }
    return files.size === 0 ? Option.none<ReadonlySet<string>>() : Option.some<ReadonlySet<string>>(files)
  })

/** The JSON report `vitest list` writes into the cache directory; a run overwrites the previous one. */
const reportName = 'test-select-list.json'

/** Vitest's answer from the records, as paths relative to the checkout, decoded once. */
const listed = (cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const report = path.join(cwd, cacheDir, reportName)
    yield* fs.makeDirectory(path.dirname(report), { recursive: true })
    const result = yield* runCommand({
      command: 'node',
      args: [path.join(cwd, 'node_modules/vitest/vitest.mjs'), 'list', '--project', project, '--sinceLastRun', '--filesOnly', `--json=${report}`],
      cwd,
      timeout: '120 seconds',
    })
    if (result.code !== 0 || result.timedOut)
      return yield* new TestSelectFailed({
        message: `\`vitest list\` could not answer from the records: ${result.stderr.trim() || `exit ${result.code}`}`,
        hint: 'Record the map again with `node --run test:record`: a run of the whole unit project writes what every file loaded.',
      })
    const text = yield* fs.readFileString(report)
    const rows = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(ListedFile)))(text).pipe(
      Effect.mapError(
        () =>
          new TestSelectFailed({
            message: `\`vitest list\` printed something this tool does not read: ${text.slice(0, 200)}`,
            hint: 'Check the installed Vitest against package.json: `vitest list --filesOnly --json=<file>` is its own JSON shape.',
          }),
      ),
    )
    return rows.map(row => path.relative(cwd, row.file))
  })

/**
 * The files a change has to run, or the reason the whole `unit` project runs instead.
 *
 * `base` names the revision the change is read against (`@-` in a jj workspace, `HEAD` in a git checkout); `cwd` is the
 * checkout, whose `node_modules/.vitest` holds the records.
 */
export const select = (input: {
  readonly base: string
  readonly cwd: string
}): Effect.Effect<Selection, TestSelectFailed, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const changes = yield* changed(input)
    const touched = (status: string) => changes.filter(change => change.status === status).map(change => change.path)
    const toolchainPaths = changes.map(change => change.path).filter(toolchain)
    if (toolchainPaths.length > 0) return { _tag: 'Full' as const, reason: 'toolchain' as const, paths: toolchainPaths }
    const added = touched('A')
    if (added.length > 0) return { _tag: 'Full' as const, reason: 'added' as const, paths: added }
    const deleted = touched('D')
    if (deleted.length > 0) return { _tag: 'Full' as const, reason: 'deleted' as const, paths: deleted }
    const records = yield* recordedFiles(input.cwd)
    if (Option.isNone(records)) return { _tag: 'Full' as const, reason: 'no-record' as const, paths: [] }
    const files = yield* listed(input.cwd)
    const unrecorded = files.filter(file => !records.value.has(file))
    return { _tag: 'Selected' as const, files, recorded: files.length - unrecorded.length, unrecorded }
  }).pipe(
    // The filesystem is the one boundary the steps above read: a cache directory or report the process may not read is
    // the record being unavailable, which a caller answers with the whole project.
    Effect.catchTag('PlatformError', error =>
      Effect.fail(
        new TestSelectFailed({
          message: `test-select could not read this checkout: ${error.message}`,
          hint: 'Check that `node_modules/.vitest` is readable and that the VCS is installed, then run `node --run test:select` again.',
        }),
      ),
    ),
    Effect.withSpan('test-select select'),
  )
