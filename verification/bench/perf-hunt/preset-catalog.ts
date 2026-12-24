/**
 * What one preset catalog load costs, and therefore what `agentPresets.resolve` cost on every model call before the
 * catalog was cached per generation.
 *
 *   node verification/bench/perf-hunt/preset-catalog.ts [presets=50] [loads=20]
 *
 * Writes `presets` valid preset files into a temp home, then times `loadCatalog` `loads` times (readDirectory plus one
 * read and JSON decode per file) and prints the median. The plugin now runs it once per generation instead of once per
 * resolve/list/find. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { loadCatalog } from '../../../plugins/agent-presets/src/catalog.ts'

const presets = Number(process.argv[2] ?? 50)
const loads = Number(process.argv[3] ?? 20)

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0)
}
const round = (value: number) => Math.round(value * 1000) / 1000

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-preset-bench-' })
  const directory = path.join(home, 'agents')
  yield* fs.makeDirectory(directory, { recursive: true })
  const instructions = 'Read the changelog first. '.repeat(40)
  yield* Effect.forEach(
    Array.from({ length: presets }, (_, index) => `p${index}`),
    id => fs.writeFileString(path.join(directory, `${id}.json`), JSON.stringify({ id, name: id, description: `${id} preset`, instructions, tags: ['bench'] })),
    { discard: true },
  )

  const samples: Array<number> = []
  for (let load = 0; load < loads; load++) {
    const start = performance.now()
    const loaded = yield* loadCatalog({ fs, path, locations: { home, project: null, projectTrusted: false }, config: [], disabled: [] })
    samples.push(performance.now() - start)
    if (load === 0) yield* Effect.sync(() => void loaded)
  }

  return { presets, loads, medianMsPerLoad: round(median(samples)), minMs: round(Math.min(...samples)) }
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program).then(result => console.log(JSON.stringify(result)))
