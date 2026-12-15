import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, Effect, FileSystem, Option, Path, Record, Runtime, Schema, Stdio } from 'effect'

/**
 * `node tooling/test-select/merge-record.ts --into <map dir> --from <record dir>`: fold the unit rows a partial run
 * recorded into the lander's map, so a test file the map does not know stops running on every gate (owner, 2026-12-13:
 * the map from Dec 8 left 201 unit files unrecorded, and each ran on every landing until main-check refreshed it).
 *
 * Only the rows the map lacks are taken: a gate runs main plus one line, and a line that is refused would otherwise
 * rewrite the rows of files main still has. A file the map knows keeps its row until main-check's full run replaces the
 * map. Durations (`results.json`) are folded the same way, so the budget prices the new file instead of guessing.
 */

const Row = Schema.Struct({ at: Schema.optionalKey(Schema.Number), deps: Schema.Array(Schema.Number) })
const ProjectRecord = Schema.Struct({
  modules: Schema.Array(Schema.String),
  config: Schema.optionalKey(Row),
  globalSetup: Schema.optionalKey(Row),
  files: Schema.Record(Schema.String, Row),
})
const DependencyRecord = Schema.Struct({ version: Schema.optionalKey(Schema.Number), projects: Schema.Record(Schema.String, ProjectRecord) })
type DependencyRecord = typeof DependencyRecord.Type

const FileResult = Schema.Struct({ duration: Schema.Number, failed: Schema.optionalKey(Schema.Boolean) })
const Results = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  projects: Schema.Record(Schema.String, Schema.Struct({ files: Schema.Record(Schema.String, FileResult) })),
})
type Results = typeof Results.Type

/** `into` with every file row of `from` it lacks, the modules re-interned into `into`'s list; the files taken, sorted. */
export const mergeRecord = (input: { readonly into: DependencyRecord; readonly from: DependencyRecord }) => {
  const taken: Array<string> = []
  const projects = Record.map(input.into.projects, (project, name) => {
    const source = input.from.projects[name]
    if (source === undefined) return project
    const modules = [...project.modules]
    const index = new Map(modules.map((module, at) => [module, at]))
    const intern = (module: string) => {
      const known = index.get(module)
      if (known !== undefined) return known
      index.set(module, modules.length)
      modules.push(module)
      return modules.length - 1
    }
    const files = { ...project.files }
    for (const [file, row] of Object.entries(source.files)) {
      if (file in files) continue
      const deps = row.deps.flatMap(at => Option.toArray(Option.fromUndefinedOr(source.modules[at])).map(intern))
      files[file] = row.at === undefined ? { deps } : { at: row.at, deps }
      taken.push(`${name}:${file}`)
    }
    return { ...project, modules, files }
  })
  return { record: { ...input.into, projects }, taken: taken.sort() }
}

/** `into` with the durations of the files it lacks from `from`. */
export const mergeResults = (input: { readonly into: Results; readonly from: Results }): Results => ({
  ...input.into,
  projects: Record.map(input.into.projects, (project, name) => ({ files: { ...input.from.projects[name]?.files, ...project.files } })),
})

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(DependencyRecord))
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
}

const usage = 'node tooling/test-select/merge-record.ts --into <map dir> --from <record dir>'

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const value = (flag: string) => Option.fromUndefinedOr(args[args.indexOf(flag) + 1]).pipe(Option.filter(() => args.includes(flag)))
  const into = value('--into')
  const from = value('--from')
  if (Option.isNone(into) || Option.isNone(from))
    return yield* new UsageError({ message: `merge-record: ${usage}`, hint: "Name the lander map with --into and the run's record folder with --from." })
  const read = <A>(decode: (text: string) => Option.Option<A>, file: string) =>
    Effect.map(Effect.option(fs.readFileString(file)), text => Option.flatMap(text, decode))
  const mapDeps = path.join(into.value, 'dependencies.json')
  const [left, right] = [yield* read(decodeRecord, mapDeps), yield* read(decodeRecord, path.join(from.value, 'dependencies.json'))]
  // No map, or no run record: nothing to fold, and never a map built from one partial run.
  if (Option.isNone(left) || Option.isNone(right)) return yield* Console.log('merge-record: nothing to fold (no map or no run record)')
  const merged = mergeRecord({ into: left.value, from: right.value })
  if (Array.isReadonlyArrayNonEmpty(merged.taken)) yield* fs.writeFileString(mapDeps, JSON.stringify(merged.record))
  const mapResults = path.join(into.value, 'results.json')
  const [was, ran] = [yield* read(decodeResults, mapResults), yield* read(decodeResults, path.join(from.value, 'results.json'))]
  if (Option.isSome(was) && Option.isSome(ran) && Array.isReadonlyArrayNonEmpty(merged.taken))
    yield* fs.writeFileString(mapResults, JSON.stringify(mergeResults({ into: was.value, from: ran.value })))
  yield* Console.log(
    `merge-record: ${String(merged.taken.length)} unit file row(s) the map lacked${Array.isReadonlyArrayNonEmpty(merged.taken) ? `: ${merged.taken.slice(0, 5).join(', ')}` : ''}`,
  )
})

if (import.meta.main)
  NodeRuntime.runMain(
    program.pipe(
      Effect.catchTag('UsageError', error => Effect.andThen(Console.error(`${error.message}\n${error.hint}`), Effect.fail(error))),
      Effect.provide(NodeServices.layer),
    ),
  )
