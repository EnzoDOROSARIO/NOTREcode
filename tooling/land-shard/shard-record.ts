import { Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * `--record`'s merge of every shard's Vitest `dependencies.json`, `results.json` and read traces into the three files
 * beside the merged answer: module lists re-interned, durations scaled by each host's speed so the plan keeps one
 * reference unit, traces keyed by test file and sorted. Same merge as the shell script's inline node program.
 */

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

const FileResult = Schema.Struct({ duration: Schema.Number, failed: Schema.optionalKey(Schema.Boolean) })
const Results = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  projects: Schema.Record(Schema.String, Schema.Struct({ files: Schema.Record(Schema.String, FileResult) })),
})

const Trace = Schema.Struct({
  file: Schema.optionalKey(Schema.String),
  read: Schema.optionalKey(Schema.Array(Schema.String)),
  listed: Schema.optionalKey(Schema.Array(Schema.String)),
  probed: Schema.optionalKey(Schema.Array(Schema.String)),
})

const decodeDependencies = Schema.decodeUnknownOption(Schema.fromJsonString(DependencyRecord))
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))
const decodeTrace = Schema.decodeUnknownOption(Schema.fromJsonString(Trace))

interface DependencyProjectOut {
  readonly modules: ReadonlyArray<string>
  readonly files: Record<string, ModuleRef>
  readonly config?: ModuleRef | undefined
  readonly globalSetup?: ModuleRef | undefined
}

interface ProjectBuilder {
  readonly modules: Array<string>
  readonly index: Map<string, number>
  readonly files: Record<string, ModuleRef>
  config?: ModuleRef | undefined
  globalSetup?: ModuleRef | undefined
}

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

export const mergeRecordCaches = Effect.fn('shard record merge')(function* (input: { readonly out: string; readonly directories: ReadonlyArray<string> }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = (file: string) => fs.readFileString(file).pipe(Effect.option)
  const decode = <A>(decoder: (text: string) => Option.Option<A>, file: string) => Effect.map(read(file), text => Option.flatMap(text, decoder))

  const projects: Record<string, ProjectBuilder> = {}
  const results: Record<string, { readonly files: Record<string, typeof FileResult.Type> }> = {}
  const traced: Record<string, { readonly read: ReadonlyArray<string>; readonly listed: ReadonlyArray<string>; readonly probed: ReadonlyArray<string> }> = {}

  for (const directory of input.directories) {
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
        for (const [file, row] of Object.entries(project.files)) into.files[file] = remap({ project, into, row })
      }
    }
    const speedText = Option.getOrElse(yield* read(path.join(directory, 'speed')), () => '1')
    const speed = Number(speedText) || 1
    const ran = yield* decode(decodeResults, path.join(directory, 'results.json'))
    if (Option.isSome(ran)) {
      for (const [name, project] of Object.entries(ran.value.projects)) {
        const into: { readonly files: Record<string, typeof FileResult.Type> } = results[name] ?? (results[name] = { files: {} })
        for (const [file, row] of Object.entries(project.files)) into.files[file] = { ...row, duration: row.duration * speed }
      }
    }
    const reads = yield* fs.readDirectory(path.join(directory, 'reads')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    for (const entry of reads) {
      const trace = yield* decode(decodeTrace, path.join(directory, 'reads', entry))
      if (Option.isNone(trace) || trace.value.file === undefined) continue
      traced[trace.value.file] = {
        read: trace.value.read ?? [],
        listed: trace.value.listed ?? [],
        probed: trace.value.probed ?? [],
      }
    }
  }

  const dependencyProjects: Record<string, DependencyProjectOut> = {}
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
  yield* fs
    .writeFileString(path.join(input.out, 'results.json'), JSON.stringify({ version: 1, projects: results }))
    .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  const keys = Object.keys(traced).sort()
  if (keys.length > 0) {
    const files: Record<string, (typeof traced)[string]> = {}
    for (const key of keys) {
      const trace = traced[key]
      if (trace !== undefined) files[key] = trace
    }
    yield* fs
      .writeFileString(path.join(input.out, 'reads.json'), JSON.stringify({ version: 1, files }))
      .pipe(Effect.catchTag('PlatformError', () => Effect.void))
  }
})
