import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { FanInGraph, type ImportGraph } from '../../../tooling/fan-in/graph.ts'

/**
 * Compares G15's static fan-in with what unit files actually load, using Vitest's own `--experimental.recordDependencies`
 * map. Two models: today's (a literal `import('./x')` counts as an edge) and `lazy: false` (only value imports and
 * re-exports). For every recorded file it prints the modules the graph claims and the run did not load (over-claim) and
 * the modules the run loaded and the graph missed (under-claim). The numbers behind `README.md`.
 *
 *   ./node_modules/.bin/vitest run --project unit --isolate <files> --experimental.recordDependencies
 *   node verification/bench/fan-in/measure.ts [dependencies.json]
 */

const recordPath = 'node_modules/.vitest/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709/dependencies.json'
const samplePath = 'verification/bench/fan-in/sample-files.txt'

const DependencyRecord = Schema.Struct({
  projects: Schema.Record(
    Schema.String,
    Schema.Struct({
      modules: Schema.Array(Schema.String),
      files: Schema.Record(Schema.String, Schema.Struct({ deps: Schema.Array(Schema.Number) })),
    }),
  ),
})

const isModule = (path: string) => /\.tsx?$/u.test(path) && !path.includes('node_modules/') && !path.startsWith('/')

/** Every module one unit file reaches on the static graph, the file itself included. */
const closureOf = (graph: ImportGraph, test: number): Set<string> => {
  const reached = new Set<number>([test, ...graph.setup])
  const stack = [test, ...graph.setup]
  while (stack.length > 0) {
    const at = stack.pop() ?? 0
    for (const next of graph.imports[at] ?? []) {
      if (reached.has(next)) continue
      reached.add(next)
      stack.push(next)
    }
  }
  return new Set([...reached].map(at => graph.modules[at] ?? ''))
}

/** Modules the graph claims and the run did not load, and the reverse, over the modules both sides can see. */
const errors = (options: { readonly staticSet: Set<string>; readonly actual: Set<string>; readonly file: string }) => ({
  over: [...options.staticSet].filter(path => isModule(path) && !options.actual.has(path)).length,
  under: [...options.actual].filter(path => path !== options.file && !options.staticSet.has(path)).length,
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = path.resolve(import.meta.dirname, '../../..')
  const file = args.find(arg => !arg.startsWith('--')) ?? path.join(root, recordPath)
  const record = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(DependencyRecord))(yield* fs.readFileString(file))
  const unit = record.projects['unit']
  if (unit === undefined) return yield* Effect.fail(new Error(`${file} holds no unit project`))
  // The record accumulates every run that passes --experimental.recordDependencies: compare the sample list only.
  const sample = (yield* fs.readFileString(path.join(root, samplePath)))
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')

  const [today, eager] = yield* Effect.all([FanInGraph.tree(root), FanInGraph.tree(root, { lazy: false })])
  const actualOf = new Map(
    sample.flatMap(test => {
      const entry = unit.files[test]
      if (entry === undefined) return []
      return [[test, new Set(entry.deps.map(at => unit.modules[at] ?? '').filter(isModule))] as const]
    }),
  )
  const missing = sample.filter(test => !actualOf.has(test))
  if (missing.length > 0) yield* Console.log(`not recorded (run them first): ${missing.join(', ')}`)

  let recorded = 0
  const total = { todayOver: 0, todayUnder: 0, eagerOver: 0, eagerUnder: 0 }
  yield* Console.log('file\trecorded\ttoday over/under\teager over/under')
  for (const [test, actual] of [...actualOf.entries()].toSorted(([left], [right]) => left.localeCompare(right))) {
    const todayAt = today.index.get(test)
    const eagerAt = eager.index.get(test)
    if (todayAt === undefined || eagerAt === undefined) {
      yield* Console.log(`${test}\tnot in the graph (is it a unit file under a source root?)`)
      continue
    }
    const todayErrors = errors({ staticSet: closureOf(today, todayAt), actual, file: test })
    const eagerErrors = errors({ staticSet: closureOf(eager, eagerAt), actual, file: test })
    total.todayOver += todayErrors.over
    total.todayUnder += todayErrors.under
    total.eagerOver += eagerErrors.over
    total.eagerUnder += eagerErrors.under
    recorded += actual.size
    yield* Console.log(`${test}\t${actual.size}\t${todayErrors.over}/${todayErrors.under}\t${eagerErrors.over}/${eagerErrors.under}`)
  }

  yield* Console.log(`\n${actualOf.size} files, ${recorded} recorded modules between them`)
  yield* Console.log(`today (a literal import() is an edge): over-claims ${total.todayOver}, under-claims ${total.todayUnder}`)
  yield* Console.log(`lazy: false (only value imports):      over-claims ${total.eagerOver}, under-claims ${total.eagerUnder}`)

  // The modules G15 boards sit on: how many of the recorded files load each, and what each model claims.
  const hubs = ['packages/runtime-contracts/src/usage.ts', 'plugins/leftovers/src/reason.ts', 'packages/kernel/src/operation.ts']
  for (const hub of hubs) {
    const loaded = [...actualOf.values()].filter(actual => actual.has(hub)).length
    const claimed = (graph: ImportGraph) =>
      [...actualOf.keys()].filter(test => {
        const at = graph.index.get(test)
        return at !== undefined && closureOf(graph, at).has(hub)
      }).length
    yield* Console.log(`${hub}: recorded in ${loaded}, today claims ${claimed(today)}, lazy: false claims ${claimed(eager)}`)
  }
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
