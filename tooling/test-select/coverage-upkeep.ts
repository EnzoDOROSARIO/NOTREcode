import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Path, Runtime, Schema, Stdio } from 'effect'
import { TestSelectCore } from '@notrecode/project-checks/test-select'
import { TrackedLinks } from '@notrecode/project-checks/tracked-links'
import { Results } from './hold-durations.ts'

/**
 * `coverage.json` of the lander's test map, kept up a slice at a time. It says which functions each unit test file
 * executed, and is what lets the selector drop a file that loads a changed module and runs none of what changed
 * (`plugins/project-checks/src/function-carry.ts`). Recording it needs `--isolate`, several times slower than the run
 * main-check gives its verdict with, so main-check never records it there: after its verdict it records some files.
 *
 *   prune --map <map> --record <run> --sha <commit>   main-check, before it installs `<run>` as the map: drops the rows the commits since
 *                                       the last prune may have made untrue, and stamps the rest with `<commit>`
 *   pick --map <map> --seconds <n> --out <file>   the files to record next, at most `n` recorded seconds of them
 *   fold --map <map> --from <run> --sha <commit>      adds what `shard-unit.ts --record` recorded for them
 *
 * A row is true for a commit when nothing the file executed or read has moved since it was recorded. The selector answers
 * that: asked about the commits since the last prune, a file it does not select, or carries, keeps its row; any other loses
 * it, whatever selected it, and so does every file when the selector refuses. A row that stays is compared with the
 * checkout again at each selection (`FunctionCarry.carries`), module by module.
 *
 * Every command runs in the checkout of the commit it speaks for. No `coverage.json`, or one without the commit it was
 * last pruned at, is an empty one: `prune` starts it.
 */

const Row = Schema.Struct({ passed: Schema.Boolean, modules: Schema.Array(Schema.Number) })
const Store = Schema.Struct({
  version: Schema.Literal(1),
  /** The commit every row was last checked against. */
  sha: Schema.optionalKey(Schema.String),
  /** Every distinct module record once; a row names its own by index. */
  modules: Schema.Array(Schema.Tuple([Schema.String, Schema.Json])),
  files: Schema.Record(Schema.String, Row),
})
export type Store = typeof Store.Type

const empty: Store = { version: 1, modules: [], files: {} }

/** The rows of each store in turn that `keep` accepts, a later store's over an earlier one's, with the module records they name. */
const rows = (input: { readonly sha: string | undefined; readonly from: ReadonlyArray<Store>; readonly keep: (file: string) => boolean }): Store => {
  const modules: Array<Store['modules'][number]> = []
  const index = new Map<string, number>()
  const files: Record<string, Store['files'][string]> = {}
  for (const [at, store] of input.from.entries()) {
    const later = input.from.slice(at + 1)
    const moved = new Map<number, number>()
    const intern = (old: number) => {
      const known = moved.get(old)
      if (known !== undefined) return [known]
      const entry = store.modules[old]
      if (entry === undefined) return []
      const key = JSON.stringify(entry)
      const place = index.get(key) ?? modules.length
      if (place === modules.length) {
        index.set(key, place)
        modules.push(entry)
      }
      moved.set(old, place)
      return [place]
    }
    for (const [file, row] of Object.entries(store.files)) {
      if (!input.keep(file) || later.some(({ files }) => files[file] !== undefined)) continue
      const own = row.modules.flatMap(intern)
      // A row that names a record its store lacks observed something nobody can compare.
      if (own.length === row.modules.length) files[file] = { passed: row.passed, modules: own }
    }
  }
  return { version: 1, ...(input.sha === undefined ? {} : { sha: input.sha }), modules, files }
}

/**
 * The files to record next: those with no row, the ones that load the most modules first. They are the ones a change
 * selects most often only for what they load, and a second of recording buys the same share of each. A tree guard is
 * selected by a rule of its own, so its row would never be read. The first file is taken whatever it costs.
 */
const pick = (input: {
  readonly universe: ReadonlyArray<string>
  readonly known: ReadonlySet<string>
  /** How many modules each file loaded when it was last recorded; a file that is missing has no row to start from. */
  readonly loaded: ReadonlyMap<string, number>
  readonly secondsOf: (file: string) => number
  readonly budgetSeconds: number
}): ReadonlyArray<string> => {
  const guards = new Set(TestSelectCore.treeGuardsIn(input.universe))
  const next = input.universe
    .filter(file => !input.known.has(file) && !guards.has(file) && input.loaded.has(file))
    .toSorted((left, right) => (input.loaded.get(right) ?? 0) - (input.loaded.get(left) ?? 0) || left.localeCompare(right))
  let left = input.budgetSeconds
  const out: Array<string> = []
  for (const file of next) {
    const seconds = input.secondsOf(file)
    if (out.length > 0 && seconds > left) continue
    out.push(file)
    left -= seconds
    if (left <= 0) break
  }
  return out
}

export class CoverageUpkeep {
  static readonly rows = rows
  static readonly pick = pick
}

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
}

const usage =
  'node tooling/test-select/coverage-upkeep.ts prune --map <dir> --record <dir> --sha <commit> | pick --map <dir> --seconds <n> --out <file> | fold --map <dir> --from <dir> --sha <commit>'

const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(Store))
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [command = '', ...args] = yield* (yield* Stdio.Stdio).args
  const value = (flag: string) => {
    const at = args.indexOf(flag)
    const named = at < 0 ? undefined : args[at + 1]
    return named === undefined || named === ''
      ? Effect.fail(new UsageError({ message: `coverage-upkeep ${command}: ${flag} is missing`, hint: `Usage: ${usage}` }))
      : Effect.succeed(named)
  }
  const root = yield* fs.realPath('.')
  const read = (file: string) => Effect.option(fs.readFileString(file))
  const storeIn = (directory: string) => Effect.map(read(path.join(directory, 'coverage.json')), text => Option.flatMap(text, decodeStore))
  const write = (directory: string, store: Store) =>
    Effect.gen(function* () {
      const file = path.join(directory, 'coverage.json')
      yield* fs.writeFileString(`${file}.new`, JSON.stringify(store))
      yield* fs.rename(`${file}.new`, file)
    })
  const recordIn = (directory: string) =>
    Effect.flatMap(read(path.join(directory, 'dependencies.json')), text => TestSelectCore.foldRecords({ cwd: root, texts: Option.toArray(text) }))
  const map = yield* value('--map')

  if (command === 'prune') {
    const record = yield* value('--record')
    const sha = yield* value('--sha')
    const store = Option.getOrElse(yield* storeIn(map), () => empty)
    const base = store.sha
    if (base === undefined) {
      yield* write(map, { ...empty, sha })
      return yield* Console.log(`coverage: started at ${sha.slice(0, 12)}, no file recorded yet`)
    }
    const changes = yield* TestSelectCore.changed({ cwd: root, base })
    const universe = yield* TestSelectCore.unitFiles(root)
    const texts = TestSelectCore.textAt({ root, base, jj: false })
    const coverage = yield* TestSelectCore.coverageIn(map)
    const selection = yield* TestSelectCore.answer({
      root,
      changes,
      records: yield* recordIn(record),
      traces: TestSelectCore.foldTraces({
        merged: yield* read(path.join(record, 'reads.json')),
        files: [],
        links: yield* TrackedLinks.read({ cwd: root, tracked: yield* TestSelectCore.trackedLinks(root) }),
      }),
      coverage,
      universe: Effect.succeed(universe),
      text: file => fs.readFileString(file).pipe(Effect.orElseSucceed(() => '')),
      after: file => Effect.option(fs.readFileString(path.join(root, file))),
      before: texts,
    })
    const had = Object.keys(store.files).length
    const collected = new Set(universe)
    const selected = selection._tag === 'Full' ? collected : new Set(selection.files)
    const next = rows({ sha, from: [store], keep: file => collected.has(file) && !selected.has(file) })
    yield* write(map, next)
    const why = selection._tag === 'Full' ? `; every row, ${TestSelectCore.fullReason(selection)}` : ''
    return yield* Console.log(`coverage: ${String(Object.keys(next.files).length)} of ${String(had)} rows still hold at ${sha.slice(0, 12)}${why}`)
  }

  if (command === 'pick') {
    const budgetSeconds = Number(yield* value('--seconds'))
    const out = yield* value('--out')
    const store = Option.getOrElse(yield* storeIn(map), () => empty)
    const record = yield* recordIn(map)
    const results = Option.flatMap(yield* read(path.join(map, 'results.json')), decodeResults)
    const durations = Option.getOrUndefined(results)?.projects['unit']?.files ?? {}
    const universe = yield* TestSelectCore.unitFiles(root)
    const known = new Set(Object.keys(store.files))
    // A store nobody pruned at a commit cannot say which rows hold, so nothing is added to it.
    const files =
      store.sha === undefined || !(budgetSeconds > 0) || Option.isNone(record)
        ? []
        : pick({
            universe,
            known,
            loaded: new Map([...record.value.files].map(([file, modules]) => [file, modules.size])),
            secondsOf: file => (durations[file]?.duration ?? 3000) / 1000,
            budgetSeconds,
          })
    yield* fs.writeFileString(out, files.map(file => `${file}\n`).join(''))
    return yield* Console.log(`coverage: ${String(files.length)} files to record, ${String(known.size)} of ${String(universe.length)} recorded`)
  }

  if (command === 'fold') {
    const from = yield* storeIn(yield* value('--from'))
    const store = Option.getOrElse(yield* storeIn(map), () => empty)
    if (Option.isNone(from)) return yield* Console.log('coverage: the run recorded nothing')
    // Between pruning at one commit and recording at another, a row could be missing the commits in between.
    if (store.sha !== (yield* value('--sha'))) return yield* Console.log('coverage: not added, the map speaks for another commit')
    const next = rows({ sha: store.sha, from: [store, from.value], keep: () => true })
    yield* write(map, next)
    const failed = Object.values(from.value.files).filter(row => !row.passed).length
    return yield* Console.log(
      `coverage: ${String(Object.keys(from.value.files).length)} files recorded${failed === 0 ? '' : `, ${String(failed)} of them not passing`}, ${String(Object.keys(next.files).length)} in all`,
    )
  }

  return yield* new UsageError({ message: `coverage-upkeep: unknown command '${command}'`, hint: `Usage: ${usage}` })
})

if (import.meta.main)
  NodeRuntime.runMain(
    program.pipe(
      Effect.catchTag('UsageError', error => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))),
      Effect.provide(NodeServices.layer),
    ),
  )
