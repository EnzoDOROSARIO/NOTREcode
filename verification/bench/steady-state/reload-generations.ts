import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { Host } from '../../../packages/host/src/index.ts'
import { connectLocal } from '../../../packages/sdk/src/index.ts'

/**
 * The generation-leak bench: one local runtime watching its home `plugins/` directory, N edits of a plugin file, each
 * waited out until `bench.ping` answers the new version. Every generation's setup allocates `--ballast` array slots, so a
 * retired generation that is never released shows up as that much heap per reload. Heap is read after a forced GC.
 *
 *   node --expose-gc verification/bench/steady-state/reload-generations.ts [--reloads 100] [--every 20] [--ballast 1000000] [--json]
 *
 * Reports reload latency (file write → new version served) and heap growth per reload between the first and the last
 * sample. A bench, not a test: it never asserts on time.
 */

class ReloadBenchFailed extends Schema.TaggedError<ReloadBenchFailed>()('ReloadBenchFailed', { message: Schema.String, hint: Schema.String }) {}

const parse = (args: ReadonlyArray<string>) => {
  const value = (flag: string, fallback: number) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback
  }
  return { reloads: value('--reloads', 100), every: value('--every', 20), ballast: value('--ballast', 1_000_000), json: args.includes('--json') }
}

const source = (version: string, ballast: number) => `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'

const ping = defineOperation({ id: 'bench.ping', kind: 'query', input: Schema.Struct({}), output: Schema.Struct({ version: Schema.String, size: Schema.Number }) })

export default definePlugin({
  id: 'bench-reload',
  version: '${version}',
  operations: [ping],
  setup: Effect.sync(() => {
    const ballast = new Array(${ballast}).fill('${version}')
    return [contribute(ping).impl({ name: 'v', run: () => Effect.succeed({ version: '${version}', size: ballast.length }) })]
  }),
})
`

const Ping = Schema.Struct({ version: Schema.String })
const decodePing = Schema.decodeUnknownOption(Ping)

const megabytes = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10

const heapAfterGc = Effect.gen(function* () {
  for (let attempt = 0; attempt < 3; attempt++) {
    globalThis.gc?.()
    yield* Effect.yieldNow
  }
  const memory = yield* (yield* Host).memory

  return megabytes(memory.heapUsed)
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const options = parse(yield* (yield* Stdio.Stdio).args)
  if (globalThis.gc === undefined)
    return yield* new ReloadBenchFailed({
      message: 'heap after GC needs the V8 GC hook',
      hint: 'Run `node --expose-gc verification/bench/steady-state/reload-generations.ts`.',
    })
  const root = yield* fs.makeTempDirectory({ prefix: 'notrecode-reload-' })
  const home = path.join(root, 'home')
  const file = path.join(home, 'plugins', 'bench.plugin.ts')
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFileString(file, source('1.0.0', options.ballast))
  const client = connectLocal({ home, project: null, pluginLoad: 'watch', capabilities: [] })

  const served = (version: string) =>
    Effect.gen(function* () {
      const started = performance.now()
      for (;;) {
        const answer = yield* Effect.tryPromise(() => client.call('bench.ping', {})).pipe(Effect.option)
        if (answer._tag === 'Some' && decodePing(answer.value).pipe(option => option._tag === 'Some' && option.value.version === version))
          return performance.now() - started
        if (performance.now() - started > 60_000)
          return yield* new ReloadBenchFailed({
            message: `version ${version} was not served after 60 s`,
            hint: 'Run the bench by hand; the plugin host may have rejected the file.',
          })
        yield* Effect.sleep('5 millis')
      }
    })

  const samples: Array<{ readonly reload: number; readonly heapMb: number }> = []
  const latencies: Array<number> = []
  yield* Effect.ensuring(
    Effect.gen(function* () {
      yield* served('1.0.0')
      samples.push({ reload: 0, heapMb: yield* heapAfterGc })
      for (let reload = 1; reload <= options.reloads; reload++) {
        const version = `1.0.${reload}`
        yield* fs.writeFileString(file, source(version, options.ballast))
        latencies.push(yield* served(version))
        if (options.every > 0 && reload % options.every === 0) samples.push({ reload, heapMb: yield* heapAfterGc })
      }
    }),
    Effect.promise(() => client.close()).pipe(Effect.ignore),
  )
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)
  const sorted = latencies.toSorted((left, right) => left - right)
  const first = samples[1] ?? samples[0]
  const last = samples.at(-1)
  const growth = first !== undefined && last !== undefined && last.reload > first.reload ? (last.heapMb - first.heapMb) / (last.reload - first.reload) : 0
  const report = {
    row: 'RELOAD1',
    reloads: options.reloads,
    ballastMbPerGeneration: megabytes(options.ballast * 8),
    reloadMs: { p50: Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0), p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0) },
    heapGrowthMbPerReload: Math.round(growth * 100) / 100,
    samples,
  }
  yield* Console.log(JSON.stringify(report))
  if (!options.json)
    yield* Console.error(
      `reload generations · ${options.reloads} reloads, ${report.ballastMbPerGeneration} MB ballast per generation · reload p50 ${report.reloadMs.p50} ms · heap ${report.heapGrowthMbPerReload} MB per reload`,
    )
})

await Effect.runPromise(
  program.pipe(
    Effect.catchTag('ReloadBenchFailed', error => Console.error(`${error.message}\n${error.hint}`)),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
  ),
)
