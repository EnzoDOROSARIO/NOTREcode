import { Duration, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Selection, TestSelectFailed, type TestSelection } from './contracts.ts'
import { segmentPattern, treeGuardsIn } from './tree-guards.ts'

export { type Selection, TestSelectFailed, type TestSelection }

/**
 * Which `unit` test files a change has to run, answered from Vitest's own record of the modules every test file loaded
 * (`experimental.recordDependencies`, on in `vitest.config.ts`) and refused when the record cannot carry the answer.
 *
 * Why the record: [bench/test-select](../../bench/test-select/README.md) planted a regression in ten real commits and
 * scored five selectors against single-file-verified ground truth. Vitest's record caught all 8 catchable bugs with no
 * false-safe, picked a median of 116 files against the static walk's 296, and answered in under a second. The static walk
 * and `@astahmer/module-graph` added nothing over it, so this tool adds only the cases Vitest cannot see: a toolchain file
 * (or a module the unit project's config or global setup imports) that decides which files run, a file added, deleted or
 * renamed, a modified file no record names as a module, no record at all — and every unit test file the record does not
 * know, which always runs.
 *
 * Two things this tool does that a bare `vitest list --changed <base>` cannot:
 *
 * 1. **It reads the change from jj.** Vitest's default `git` provider runs `git diff` in the working copy, which a jj
 *    workspace does not have (`VITEST_GIT_COMMAND_FAILED`), so the change comes from `jj diff --summary --from <base>`
 *    (`git diff --name-status -z --no-renames` and `git ls-files -z --others` when the checkout has no `.jj`, because a
 *    git path is only a whole path with `-z`).
 * 2. **It compares the change itself to the record, rather than asking Vitest what moved since its last run.**
 *    `--sinceLastRun` compares the record's timestamps against the checkout's files, so any run — including the one this
 *    tool hands over — refreshes the record and the next selection of the same unlanded change answers nothing. The
 *    record the answer comes from is a list of modules per test file, so `select` reads it and matches the changed paths
 *    against those lists, which is the same rule Vitest applies to `--changed <base>` — with the change named by `base`.
 */

/** The cache directory `vitest.config.ts` pins, and the record inside it: `<cacheDir>/vitest/<hash>/dependencies.json`. */
const cacheDir = 'node_modules/.vitest'
const recordFile = 'dependencies.json'

/** The Vitest entry point this asks for the unit project's files, inside the checkout the record belongs to. */
const vitestBin = 'node_modules/vitest/vitest.mjs'

/** The only project the record can answer for: a `system` file spawns processes, and no record sees what a child loaded. */
const projectName = 'unit'

/**
 * One project's record, as much as this tool reads: the modules its last run loaded (`modules`, as paths relative to the
 * checkout), the indices of the ones that decide which files run or what they load (`config`, `globalSetup`), and, per
 * test file, the indices into that list it loaded (`files.<test>.deps`).
 */
const ProjectRecord = Schema.Struct({
  modules: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The config files the project read (`vitest.config.ts` and every module it imports), by module index. */
  config: Schema.optionalKey(Schema.Struct({ deps: Schema.Array(Schema.Number) })),
  /** The global setup files (`tooling/test-leaks/global.ts` and every module it imports), by module index. */
  globalSetup: Schema.optionalKey(Schema.Struct({ deps: Schema.Array(Schema.Number) })),
  files: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ deps: Schema.Array(Schema.Number) }))),
})
type ProjectRecord = typeof ProjectRecord.Type

/** The record file itself: every project its last run recorded, keyed by project name. */
const Records = Schema.Struct({ projects: Schema.Record(Schema.String, ProjectRecord) })

/** What the record knows about the `unit` project: per test file, the absolute paths of every module its last run loaded. */
type Recorded = ReadonlyMap<string, ReadonlySet<string>>

/**
 * Everything one record answers for the `unit` project: `files` is what each test file loaded, `inputs` the absolute
 * paths of the modules that decide which files run or what they load — the project's config files and its global setup,
 * with everything either one imports. An edit to an input is an edit to the toolchain, not to a module a test loaded.
 */
interface RecordedFiles {
  readonly files: Recorded
  readonly inputs: ReadonlySet<string>
}

/** A changed path and the VCS status letter: `A` added, `D` deleted, `M` modified, `R` renamed. */
interface Change {
  readonly path: string
  readonly status: string
}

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
 * The change `jj diff --summary` prints: one status letter and a path per line, with a rename naming both paths. A
 * renamed file is answered as an addition of its target, because the target is what is new to the tree; a record that
 * read the source says nothing about what the destination loads.
 */
const parseJj = (output: string): ReadonlyArray<Change> =>
  output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .flatMap(line => {
      const [code = '', ...rest] = line.split(/[\s\t]+/)
      const status = code.charAt(0)
      const named = rest.join(' ')
      if (named === '' || !'AMDR'.includes(status)) return []
      return [{ path: status === 'R' ? renameTarget(named) : named, status: status === 'R' ? 'A' : status }]
    })

/**
 * The change `git diff --name-status -z --no-renames` prints: a status field, then a path field, each terminated by a
 * NUL. `-z` is what makes a name with a space in it one path instead of two fields of a line, and `--no-renames` is what
 * keeps a rename out of the answer: it arrives as the addition and the deletion it is, so the addition rule sees it.
 */
const parseGit = (output: string): ReadonlyArray<Change> => {
  const fields = output.split('\0')
  const changes: Array<Change> = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const named = fields[index + 1] ?? ''
    if (named === '') continue
    const code = (fields[index] ?? '').charAt(0)
    // A modification and a typechange are both a path whose content a record can still answer for; anything else is a
    // path the tree gained, which no record can.
    changes.push({ path: named, status: code === 'D' ? 'D' : code === 'M' || code === 'T' ? 'M' : 'A' })
  }
  return changes
}

/** `git ls-files -z --others --exclude-standard`: every file the change created and no commit holds, one NUL each. */
const parseUntracked = (output: string): ReadonlyArray<Change> =>
  output
    .split('\0')
    .filter(name => name !== '')
    .map(path => ({ path, status: 'A' }))

/** One command that names part of the change, and the reader of its output. */
interface ChangeCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly decode: (stdout: string) => ReadonlyArray<Change>
}

/**
 * The files a change touched, as the VCS names them. The status letter is what the added/deleted/renamed rules need,
 * which is why this reads jj's `--summary` rather than `--name-only`: the same one process, with the letter in front of
 * the path. A git checkout needs two commands, because `git diff` cannot see a file no commit holds.
 */
const changed = (input: { readonly cwd: string; readonly base: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const commands: ReadonlyArray<ChangeCommand> = (yield* fs.exists(path.join(input.cwd, '.jj')))
      ? [{ command: 'jj', args: ['diff', '--summary', '--from', input.base], decode: parseJj }]
      : [
          { command: 'git', args: ['diff', '--name-status', '-z', '--no-renames', input.base, '--'], decode: parseGit },
          { command: 'git', args: ['ls-files', '-z', '--others', '--exclude-standard'], decode: parseUntracked },
        ]
    // In order, and the first one that cannot name the change is the answer: a later command would only name a
    // different failure. `Effect.forEach` runs these sequentially and stops at the first error.
    const outputs = yield* Effect.forEach(commands, ({ command, args, decode }) =>
      Effect.gen(function* () {
        const result = yield* runCommand({ command, args, cwd: input.cwd, timeout: '60 seconds' })
        const spelled = [command, ...args].join(' ')
        if (result.code !== 0 || result.timedOut)
          return yield* new TestSelectFailed({
            message: `\`${spelled}\` could not name the change: ${result.stderr.trim() || `exit ${result.code}`}`,
            hint: `Run \`${spelled}\` in this checkout; \`--base\` must name a revision the VCS knows (for example \`@-\`, \`origin/main\` or \`HEAD\`).`,
          })
        return decode(result.stdout)
      }),
    )
    return outputs.flat()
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

/**
 * `cwd` and a path the VCS or the record printed as one absolute path. Both print `/`-joined paths relative to the
 * checkout, and the checkouts this reads are the ones it runs on, so joining is the whole of the resolution.
 */
const absolute = (cwd: string, file: string) => (file.startsWith('/') ? file : `${cwd.replace(/\/+$/, '')}/${file}`)

/**
 * Whether one decoded record can answer for itself: every dependency index it holds is a whole number inside its own
 * module list. Vitest interns modules per project and writes their indices, so a negative, fractional or out-of-range
 * index is a file a crash or a partial write left behind, and reading it as "this row loaded no such module" would turn
 * one damaged number into a unit that looks recorded while the edge it lost is exactly the edge the change touched.
 */
const completeRecord = (record: ProjectRecord): boolean => {
  const modules = record.modules ?? []
  const inside = (index: number) => Number.isInteger(index) && index >= 0 && index < modules.length
  return [...(record.config?.deps ?? []), ...(record.globalSetup?.deps ?? []), ...Object.values(record.files ?? {}).flatMap(row => row.deps)].every(inside)
}

/**
 * The test files every record in the pinned cache directory knows, with the modules each one loaded, or `none`. A record
 * whose own indices do not all name its own modules is dropped whole, before it contributes a row or an input: the rows
 * it cannot complete would otherwise read as recorded units that nothing selects, and a unit without a valid row runs
 * through the unrecorded-universe path instead, which is the answer a record that cannot be trusted deserves.
 */
const recordedFiles = (cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(cwd, cacheDir, 'vitest')
    const entries = yield* Effect.option(fs.readDirectory(directory))
    if (Option.isNone(entries)) return Option.none<RecordedFiles>()
    // One record file per run this cache directory has seen: read and decode them all, then fold the decoded ones.
    const records = yield* Effect.forEach(entries.value, entry =>
      Effect.gen(function* () {
        const text = yield* Effect.option(fs.readFileString(path.join(directory, entry, recordFile)))
        if (Option.isNone(text)) return Option.none<ProjectRecord>()
        const decoded = yield* Effect.option(Schema.decodeUnknownEffect(Schema.fromJsonString(Records))(text.value))
        if (Option.isNone(decoded)) return Option.none<ProjectRecord>()
        return Option.fromUndefinedOr(decoded.value.projects[projectName])
      }),
    )
    const recorded = new Map<string, Set<string>>()
    const inputs = new Set<string>()
    for (const facts of records) {
      if (Option.isNone(facts)) continue
      if (!completeRecord(facts.value)) continue
      const modules = (facts.value.modules ?? []).map(file => absolute(cwd, file))
      for (const index of [...(facts.value.config?.deps ?? []), ...(facts.value.globalSetup?.deps ?? [])]) {
        const module = modules[index]
        if (module !== undefined) inputs.add(module)
      }
      for (const [file, entryRecord] of Object.entries(facts.value.files ?? {})) {
        const loaded = recorded.get(file) ?? new Set<string>()
        for (const index of entryRecord.deps) {
          const module = modules[index]
          if (module !== undefined) loaded.add(module)
        }
        recorded.set(file, loaded)
      }
    }
    return recorded.size === 0 ? Option.none<RecordedFiles>() : Option.some<RecordedFiles>({ files: recorded, inputs })
  })

/** One entry of `vitest list --filesOnly --json`: the module's absolute path and the project that collected it. */
const Listed = Schema.Array(Schema.Struct({ file: Schema.String, projectName: Schema.optionalKey(Schema.String) }))

/**
 * Every `unit` test file on disk, as paths relative to the checkout, asked of Vitest itself: `list --filesOnly` is the
 * one answer that cannot disagree with what a run would collect (a `.test.ts` a name-shape guess would count and the
 * project's `include`/`exclude` would not, and the reverse). It is the universe an unrecorded file comes from, so it is
 * called only when a record exists, and a failure is a failure — never an empty list, which would read as "nothing to
 * run".
 */
const unitFiles = (cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const target = yield* fs.makeTempFileScoped({ suffix: '.json' })
      const args = [path.join(cwd, vitestBin), 'list', '--project', projectName, '--filesOnly', `--json=${target}`]
      const spelled = ['node', ...args].join(' ')
      const refused = (why: string) =>
        new TestSelectFailed({
          message: `\`${spelled}\` could not list the unit test files: ${why}`,
          hint: 'Run node node_modules/vitest/vitest.mjs list --project unit --filesOnly in this checkout to see why Vitest cannot list the unit files.',
        })
      const result = yield* runCommand({ command: 'node', args, cwd, timeout: '120 seconds' })
      if (result.timedOut) return yield* refused('it timed out')
      if (result.code !== 0) return yield* refused(result.stderr.trim() || `exit ${result.code}`)
      const text = yield* Effect.option(fs.readFileString(target))
      if (Option.isNone(text)) return yield* refused('it wrote no list')
      const decoded = yield* Effect.option(Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(text.value))
      if (Option.isNone(decoded)) return yield* refused('its answer was not the list `--filesOnly` prints')
      return decoded.value.map(entry => path.relative(cwd, entry.file))
    }),
  )

/** A refusal: the whole `unit` project runs, and these are the paths that decided it. */
const selectionFull = (reason: Extract<Selection, { _tag: 'Full' }>['reason'], paths: ReadonlyArray<string>): Extract<Selection, { _tag: 'Full' }> => ({
  _tag: 'Full',
  reason,
  paths: [...paths],
})

/**
 * A path whose loaded set the record can decide: one the change modified, or the target of a rename. An added or a
 * deleted path is refused before this, because no record can name what loaded it.
 */
const decides = (change: Change) => change.status === 'M' || change.status === 'R'

/**
 * Every path any record names: the test files it recorded, and the modules each one loaded, absolute. A modified path
 * outside this set is an input no record saw — the data file a test file reads at run time, the fixture it parses — and
 * a record lists imports, never reads, so no import edge can stand in for it.
 */
const namedBy = (records: RecordedFiles, cwd: string): ReadonlySet<string> => {
  const named = new Set<string>()
  for (const [file, loaded] of records.files) {
    named.add(absolute(cwd, file))
    for (const module of loaded) named.add(module)
  }
  for (const input of records.inputs) named.add(input)
  return named
}

/** Whether a path is a `unit` test file, by the names its project collects: `*.test.ts`, never a `*.system.test.ts`. */
const testFile = (file: string) => file.endsWith('.test.ts') && !file.endsWith('.system.test.ts')

/**
 * The `unit` files that read a contribution table, and so can be broken by a change the record has no edge to. A plugin
 * contributes a command, a tool or a generated index, and these files load the result: `cliTree` and `commandTable`
 * reach the contributed commands through generated indexes and dynamic imports, log nothing to an import graph, and the
 * plugin-boundaries and agents-md tests read the manifests and the rules table. On 2026-12-01 `mao fleet drain` and `mao
 * worker cache clear` landed with `apps/cli/test/contract.test.ts` unselected, the land gate passed and main went red;
 * CI's full unit run caught it. One named constant, because a path shape is the whole of the trigger: whatever matches
 * `tableChange` runs every file here.
 */
const tableReaders: ReadonlyArray<string> = [
  'apps/cli/test/contract.test.ts',
  'apps/cli/test/w1.test.ts',
  'apps/cli/test/render-parity.test.ts',
  'tooling/plugin-boundaries/test/*.test.ts',
  'tooling/agents-md/test/*.test.ts',
]

const tableReaderPatterns = tableReaders.map(segmentPattern)

/**
 * Whether a changed path can change what a contribution table says without any import edge to show it: a plugin's CLI
 * command, a generated index, the command table, a plugin's manifest or feature list, a plugin-boundaries config.
 */
const tableChange = (path: string): boolean =>
  /^plugins\/[^/]+\/src\/cli\//.test(path) ||
  path.endsWith('.gen.ts') ||
  path === 'apps/cli/src/command-table.ts' ||
  /^plugins\/[^/]+\/(package\.json|features\.json)$/.test(path) ||
  /^tooling\/plugin-boundaries\/[^/]+\.json$/.test(path)

/**
 * The `unit` files the change must run because it reaches them through a table and never through an import, from the
 * names `vitest list` collects: a name no `unit` project collects is not a file anything would run.
 */
const tableReadersFor = (input: { readonly changed: ReadonlyArray<string>; readonly universe: ReadonlyArray<string> }) =>
  input.changed.some(tableChange) ? input.universe.filter(file => tableReaderPatterns.some(pattern => pattern.test(file))) : []

/**
 * The files a change selects: a test file it touched, a test file whose recorded dependencies include a modified or
 * renamed module — Vitest's own rule, applied to the paths `base` names rather than to the last run's timestamps — and
 * every test file on disk the record does not know.
 *
 * `universe` is what Vitest collects, so an unrecorded file is one the record never saw run. It runs (Vitest's own rule:
 * a file without a record always runs), whether or not the change touched it: an executor workspace records the few
 * files it ran, and the ones it did not are exactly the ones a change must not skip.
 *
 * `readers` are the files `tableReadersFor` names: selected by the change's shape, not by the record, and counted as
 * unrecorded when the record does not know them, exactly like every other file a record cannot answer for.
 */
const selectedBy = (input: {
  readonly records: Recorded
  readonly changed: ReadonlyArray<Change>
  readonly universe: ReadonlyArray<string>
  readonly cwd: string
  readonly readers: ReadonlyArray<string>
}) => {
  const touched = new Set(input.changed.filter(decides).map(change => absolute(input.cwd, change.path)))
  const files: Array<string> = []
  const unrecorded: Array<string> = []
  for (const [file, loaded] of input.records) {
    if (touched.has(absolute(input.cwd, file)) || [...loaded].some(module => touched.has(module))) files.push(file)
  }
  for (const file of input.universe) {
    if (input.records.has(file) || files.includes(file)) continue
    files.push(file)
    unrecorded.push(file)
  }
  for (const file of input.readers) {
    if (files.includes(file)) continue
    files.push(file)
    if (!input.records.has(file)) unrecorded.push(file)
  }
  return { files: files.sort(), unrecorded: unrecorded.sort() }
}

/**
 * The checkout `directory` is inside: `jj root` when the folder is in a jj workspace, `git rev-parse --show-toplevel`
 * when it is in a git checkout. Both print the root, so one answer serves every later step — the VCS commands, the
 * cache directory and `vitest list` all read from it, and the caller may pass any folder of the checkout.
 */
const checkoutOf = (directory: string) =>
  Effect.gen(function* () {
    const commands: ReadonlyArray<ReadonlyArray<string>> = [
      ['jj', 'root'],
      ['git', 'rev-parse', '--show-toplevel'],
    ]
    // A tool that is not installed is not an answer: the next one may still name the checkout.
    const answers = yield* Effect.forEach(commands, ([command = '', ...args]) =>
      Effect.map(Effect.option(runCommand({ command, args, cwd: directory, timeout: '30 seconds' })), result =>
        Option.filter(result, result => result.code === 0 && !result.timedOut),
      ),
    )
    const root = answers
      .flatMap(Option.toArray)
      .map(answer => answer.stdout.trim())
      .find(name => name !== '')
    if (root === undefined)
      return yield* new TestSelectFailed({
        message: `${directory} is not inside a jj or git checkout`,
        hint: 'Run it inside the repository, or pass --directory <a folder of the checkout>.',
      })
    return root
  })

/**
 * The files a change has to run, or the reason the whole `unit` project runs instead.
 *
 * `directory` is any folder inside the checkout: the root is resolved from it first (`jj root`, then `git rev-parse
 * --show-toplevel`), and every later step reads from that root. `base` names the revision the change is read against; it
 * defaults to `@-` in a jj checkout and `HEAD` in git, the change each one would look for.
 *
 * The records are read before any rule answers, because they name the two inputs no path shape can: a module the unit
 * project's config or global setup imports decides which files run and what they load, so an edit there is a toolchain
 * edit. Then the rules apply in the order a reader needs them: a toolchain path names the file's role, a non-test
 * addition or a rename is in no record, a deletion makes every record that read the file stale, a checkout with no record
 * can answer nothing, and a modified path the record does not name is an input it never saw — and only then is a
 * selection answered, from the files the record knows plus the ones it does not.
 */
export const select = (input: {
  readonly base?: string | undefined
  readonly directory: string
}): Effect.Effect<TestSelection, TestSelectFailed, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* checkoutOf(input.directory)
    const base = input.base ?? ((yield* fs.exists(path.join(root, '.jj'))) ? '@-' : 'HEAD')
    const changes = yield* changed({ cwd: root, base })
    const records = yield* recordedFiles(root)
    // A path the record lists as the unit project's config or global setup decides which files run, which no path shape
    // (`toolchain`) can tell: those modules live wherever the project puts them.
    const inputs: ReadonlySet<string> = Option.isSome(records) ? records.value.inputs : new Set<string>()
    const selection = yield* Effect.gen(function* () {
      const toolchainPaths = changes.map(change => change.path).filter(path => toolchain(path) || inputs.has(absolute(root, path)))
      if (toolchainPaths.length > 0) return selectionFull('toolchain', toolchainPaths)
      // A new test file is selected by the unrecorded rule below: it is on disk, so `vitest list` names it.
      const added = changes.filter(change => change.status === 'A' && !testFile(change.path)).map(change => change.path)
      if (added.length > 0) return selectionFull('added', added)
      const deleted = changes.filter(change => change.status === 'D').map(change => change.path)
      if (deleted.length > 0) return selectionFull('deleted', deleted)
      if (Option.isNone(records)) return selectionFull('no-record', [])
      // Only the inputs the record names can be answered for, and it names imports. A modified file it names from nowhere
      // is an input it never saw — a data file a test file reads, a fixture it parses — and a test file that imports it
      // says nothing about the other readers: an import does not record every read.
      const named = namedBy(records.value, root)
      const unknown = changes.filter(decides).filter(change => !testFile(change.path) && !named.has(absolute(root, change.path)))
      if (unknown.length > 0)
        return selectionFull(
          'unrecorded-input',
          unknown.map(change => change.path),
        )
      const universe = yield* unitFiles(root)
      const tables = tableReadersFor({ changed: changes.map(change => change.path), universe })
      // The tree guards read the tree instead of importing it, so no record names them for any change: they always run.
      const guards = treeGuardsIn(universe)
      const readers = [...new Set([...tables, ...guards])]
      const { files, unrecorded } = selectedBy({ records: records.value.files, changed: changes, universe, cwd: root, readers })
      const answer = { _tag: 'Selected' as const, files, recorded: files.length - unrecorded.length, unrecorded }
      // The receipt: what the answer carries that no recorded import edge can, so a reader can tell a file the shape of
      // the change selected from a file the record named.
      const receipt = [...(tables.length > 0 ? (['table-readers'] as const) : []), ...(guards.length > 0 ? (['tree-guards'] as const) : [])]
      return receipt.length === 0 ? answer : { ...answer, added: receipt }
    })
    return { root, base, selection }
  }).pipe(
    // The filesystem is the one boundary the steps above read: a cache directory the process may not read is the record
    // being unavailable, which a caller answers with the whole project.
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
