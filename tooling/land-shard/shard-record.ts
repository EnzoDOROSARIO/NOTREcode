import { Effect, FileSystem, Option, Path, Record, Schema } from 'effect'
import { holdDurations, Results } from '../test-select/hold-durations.ts'
import { HostSpeed } from './host-speed.ts'

/**
 * `--record`'s merge of every shard's Vitest `dependencies.json`, `results.json`, read traces and coverage into the
 * files beside the merged answer: module lists re-interned, durations in the reference host's ms, traces keyed by test file and sorted, and each test file's coverage (tooling/vitest/trace-coverage.ts)
 * with every module record it shares with other files stored once (`coverage.json`, read by the selector's
 * `coverageOf`).
 *
 * A unit file's row keeps only the modules it ran. Vitest lists every module it could load, so each CLI test counted as a
 * loader of every command behind a lazy `import()` (2026-12-24: 48 of 58 recorded files picked for an edit of the module
 * behind `serve` never ran it). A failed file stopped early and a file that started a child process ran modules out of
 * sight: both keep Vitest's list, and so does everything that is not a module.
 *
 * `host-durations.json` keeps each host's own unscaled durations, for the split of the next run (`ShardPlan.planStatic`):
 * a file moves between hosts from run to run, so the earlier times (`previous`) stay for every file that still runs, and
 * a fresh one is held to what the host took before (`holdDurations`).
 *
 * `results.json` is those held times by the host's measured speed: how many times longer the reference host, the table's
 * first with speed 1, takes for the files of the host's share. Under 20 files the
 * reference has run too, the table's speed counts. 2026-12-23:
 * the table gave emi 1.0 where it is as fast as m1, so one run recorded 7,703 s of tests as 3,241 s: the next gates took
 * twice the files and none was split over the hosts.
 */

type FileResult = Results['projects'][string]['files'][string]

const ModuleRef = Schema.Struct({ at: Schema.optionalKey(Schema.Number), deps: Schema.Array(Schema.Number) })
type ModuleRef = typeof ModuleRef.Type

const DependencyProject = Schema.Struct({
  modules: Schema.Array(Schema.String),
  config: Schema.optionalKey(ModuleRef),
  globalSetup: Schema.optionalKey(ModuleRef),
  files: Schema.Record(Schema.String, ModuleRef),
})

const DependencyRecord = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  projects: Schema.Record(Schema.String, DependencyProject),
})

const Trace = Schema.Struct({
  file: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.Array(Schema.String)),
  listed: Schema.optionalKey(Schema.Array(Schema.String)),
  walked: Schema.optionalKey(Schema.Array(Schema.String)),
  probed: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The checkout modules the file ran; missing when it started a child process, whose modules nothing sees. */
  ran: Schema.optionalKey(Schema.Array(Schema.String)),
  spawned: Schema.optionalKey(Schema.Boolean),
  /** A bundler was loaded in the file's worker: it reads past the trace. */
  addons: Schema.optionalKey(Schema.Boolean),
})

const decodeDependencies = Schema.decodeUnknownOption(Schema.fromJsonString(DependencyRecord))
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))
const decodeTrace = Schema.decodeUnknownOption(Schema.fromJsonString(Trace))

/** One test file's coverage as the recorder writes it; the module records pass through as they are. */
const Covered = Schema.Struct({ file: Schema.String, passed: Schema.Boolean, modules: Schema.Record(Schema.String, Schema.Unknown) })
const decodeCovered = Schema.decodeUnknownOption(Schema.fromJsonString(Covered))

interface DependencyProjectOut {
  readonly modules: ReadonlyArray<string>
  readonly files: globalThis.Record<string, ModuleRef>
  readonly config?: ModuleRef | undefined
  readonly globalSetup?: ModuleRef | undefined
}

interface ProjectBuilder {
  readonly modules: Array<string>
  readonly index: Map<string, number>
  readonly files: globalThis.Record<string, ModuleRef>
  config?: ModuleRef | undefined
  globalSetup?: ModuleRef | undefined
}

const isModule = /\.(?:[cm]?[jt]s|[jt]sx)$/u

/** `row` without the modules the file never ran. */
const narrowed = (input: { readonly modules: ReadonlyArray<string>; readonly row: ModuleRef; readonly ran: ReadonlySet<string> }): ModuleRef => ({
  ...input.row,
  deps: input.row.deps.filter(at => {
    const module = input.modules[at] ?? ''
    return !isModule.test(module) || module.includes('node_modules/') || input.ran.has(module)
  }),
})

const remap = (input: { readonly project: typeof DependencyProject.Type; readonly into: ProjectBuilder; readonly row: ModuleRef }): ModuleRef => {
  const intern = (at: number) => {
    const module = input.project.modules[at] ?? ''
    const known = input.into.index.get(module)
    if (known !== undefined) return known
    input.into.index.set(module, input.into.modules.length)
    input.into.modules.push(module)

    return input.into.modules.length - 1
  }

  const deps = input.row.deps.map(intern)
  return input.row.at === undefined ? { deps } : { at: input.row.at, deps }
}

export const mergeRecordCaches = Effect.fn('shard record merge')(function* (input: {
  readonly out: string
  readonly directories: ReadonlyArray<string>
  /** The `host-durations.json` of the runs before; a missing file is a first run. */
  readonly previous: string
  /** The host whose ms the recorded durations are in; undefined goes by the table's speeds. */
  readonly reference: string | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = (file: string) => fs.readFileString(file).pipe(Effect.option)
  const decode = <A>(decoder: (text: string) => Option.Option<A>, file: string) => Effect.map(read(file), text => Option.flatMap(text, decoder))

  const projects: globalThis.Record<string, ProjectBuilder> = {}
  const shares: Array<{ readonly host: string; readonly table: number; readonly project: string; readonly files: globalThis.Record<string, FileResult> }> = []
  const ranNow = new Set<string>()
  const byHost: globalThis.Record<string, { readonly files: globalThis.Record<string, FileResult> }> = {}
  const traced: globalThis.Record<
    string,
    {
      readonly read: ReadonlyArray<string>
      readonly listed: ReadonlyArray<string>
      readonly walked?: ReadonlyArray<string>
      readonly probed: ReadonlyArray<string>
      /** The trace names everything the file read. */
      readonly complete: boolean
    }
  > = {}
  const ranModules = new Map<string, ReadonlySet<string>>()
  // Most files load the same modules unchanged and observe them alike: each distinct (path, record) is kept once.
  const records: Array<readonly [string, unknown]> = []
  const recordIndex = new Map<string, number>()
  const covered: globalThis.Record<string, { readonly passed: boolean; readonly modules: ReadonlyArray<number> }> = {}

  for (const directory of input.directories) {
    // Vitest keeps a file's last time and modules on a host long after another host took the file over: only this run's share counts,
    // or a host's old row replaces the fresh one of the host that just ran the file.
    const share = Option.map(yield* read(path.join(directory, 'files')), text => new Set(text.split(/\s+/u).filter(Boolean)))
    const inShare = (file: string) => Option.isNone(share) || share.value.has(file)
    const dependencies = yield* decode(decodeDependencies, path.join(directory, 'dependencies.json'))
    if (Option.isSome(dependencies)) {
      for (const [name, project] of Object.entries(dependencies.value.projects)) {
        const into: ProjectBuilder =
          projects[name] ??
          (projects[name] = {
            modules: [],
            index: new Map(),
            files: {},
          })
        if (project.config !== undefined) {
          const config = remap({ project, into, row: project.config })
          into.config ??= config
        }
        if (project.globalSetup !== undefined) {
          const globalSetup = remap({ project, into, row: project.globalSetup })
          into.globalSetup ??= globalSetup
        }
        for (const [file, row] of Object.entries(project.files)) if (inShare(file)) into.files[file] = remap({ project, into, row })
      }
    }
    const table = Number(Option.getOrElse(yield* read(path.join(directory, 'speed')), () => '1')) || 1
    const host = Option.getOrElse(yield* read(path.join(directory, 'host')), () => '').trim()
    const ran = yield* decode(decodeResults, path.join(directory, 'results.json'))
    if (Option.isSome(ran)) {
      for (const [project, { files }] of Object.entries(ran.value.projects)) {
        const mine = Record.filter(files, (_, file) => inShare(file))
        shares.push({ host, table, project, files: mine })
        for (const file of Object.keys(mine)) ranNow.add(file)
      }
      const unit = ran.value.projects['unit']
      if (host !== '' && unit !== undefined) byHost[host] = { files: { ...byHost[host]?.files, ...unit.files } }
    }
    const reads = yield* fs.readDirectory(path.join(directory, 'reads')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const entry of reads) {
      const trace = yield* decode(decodeTrace, path.join(directory, 'reads', entry))
      if (Option.isNone(trace) || trace.value.file === undefined) continue
      traced[trace.value.file] = {
        read: trace.value.read ?? [],
        listed: trace.value.listed ?? [],
        // Absent stays absent: the cache reads a trace without it as one that walked every folder it listed.
        ...(trace.value.walked === undefined ? {} : { walked: trace.value.walked }),
        probed: trace.value.probed ?? [],
        complete: trace.value.spawned === false && trace.value.addons === false,
      }
      if (trace.value.ran === undefined) ranModules.delete(trace.value.file)
      else ranModules.set(trace.value.file, new Set(trace.value.ran))
    }
    const coverage = yield* fs.readDirectory(path.join(directory, 'coverage')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const entry of coverage) {
      const file = yield* decode(decodeCovered, path.join(directory, 'coverage', entry))
      if (Option.isNone(file)) continue
      const modules = Object.entries(file.value.modules).map(([module, record]) => {
        const key = JSON.stringify([module, record])
        const known = recordIndex.get(key)
        if (known !== undefined) return known
        recordIndex.set(key, records.length)
        records.push([module, record])
        return records.length - 1
      })
      covered[file.value.file] = { passed: file.value.passed, modules }
    }
  }

  const failed = new Set(shares.flatMap(({ files }) => Object.entries(files).flatMap(([file, row]) => (row.failed === true ? [file] : []))))
  const unit = projects['unit']
  if (unit !== undefined)
    for (const [file, ran] of ranModules) {
      const row = unit.files[file]
      if (row !== undefined && !failed.has(file)) unit.files[file] = narrowed({ modules: unit.modules, row, ran })
    }

  const dependencyProjects: globalThis.Record<string, DependencyProjectOut> = {}
  for (const [name, project] of Object.entries(projects)) {
    dependencyProjects[name] = {
      modules: project.modules,
      files: project.files,
      ...(project.config === undefined ? {} : { config: project.config }),
      ...(project.globalSetup === undefined ? {} : { globalSetup: project.globalSetup }),
    }
  }
  yield* fs
    .writeFileString(path.join(input.out, 'dependencies.json'), JSON.stringify({ version: 2, projects: dependencyProjects }))
    .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  const old = Option.getOrElse(yield* decode(decodeResults, input.previous), (): Results => ({ projects: {} }))
  const held = holdDurations({ fresh: { projects: byHost }, old }).projects
  const names = [...new Set([...Object.keys(old.projects), ...Object.keys(held)])]
  const hosts = Object.fromEntries(
    names.map(name => [name, { files: Record.filter({ ...old.projects[name]?.files, ...held[name]?.files }, (_, file) => ranNow.has(file)) }]),
  )
  yield* fs
    .writeFileString(path.join(input.out, 'host-durations.json'), JSON.stringify({ version: 1, projects: hosts }))
    .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  const speeds: globalThis.Record<string, number> = {}
  const results: globalThis.Record<string, { readonly files: globalThis.Record<string, FileResult> }> = {}
  for (const { host, table, project, files } of shares) {
    const own = project === 'unit' ? held[host]?.files : undefined
    const times = Record.map(files, (row, file) => own?.[file] ?? row)
    // Only what this run measured: a host's times of earlier runs were taken beside other work, at another pace.
    const measured = input.reference === undefined ? undefined : HostSpeed.ratio({ from: times, to: hosts[input.reference]?.files })
    const speed = host === input.reference ? 1 : (measured ?? table)
    if (host !== '') speeds[host] = speed
    const into = results[project] ?? (results[project] = { files: {} })
    for (const [file, row] of Object.entries(times)) into.files[file] = { ...row, duration: row.duration * speed }
  }
  yield* fs
    .writeFileString(path.join(input.out, 'results.json'), JSON.stringify({ version: 1, projects: results }))
    .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  const keys = Object.keys(traced).sort()
  if (keys.length > 0) {
    const files: globalThis.Record<string, (typeof traced)[string]> = {}
    for (const key of keys) {
      const trace = traced[key]
      // A failed file may have stopped before the read it would have made.
      if (trace !== undefined) files[key] = { ...trace, complete: trace.complete && !failed.has(key) }
    }
    yield* fs
      .writeFileString(path.join(input.out, 'reads.json'), JSON.stringify({ version: 1, files }))
      .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  }
  const coveredKeys = Object.keys(covered).sort()
  if (coveredKeys.length > 0) {
    const files: globalThis.Record<string, (typeof covered)[string]> = {}
    for (const key of coveredKeys) {
      const file = covered[key]
      if (file !== undefined) files[key] = file
    }
    yield* fs
      .writeFileString(path.join(input.out, 'coverage.json'), JSON.stringify({ version: 1, modules: records, files }))
      .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  }

  return speeds
})
