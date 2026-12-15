/**
 * What one idle second of the processes attention pass costs.
 *
 *   node verification/bench/perf-hunt/attention-ledger.ts [processes=500] [stopped=250]
 *
 * Tracks `processes` logs, removes `stopped` of them (what a stopped or cleaned-up process leaves), then runs three
 * passes and prints the `fs.stat` calls per pass and the entry count. Every tracked entry costs one stat per pass
 * forever, so a ledger that never forgets grows with every process ever started; a pruned one costs only live logs.
 * JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { makeAttention } from '../../../plugins/processes/src/attention.ts'

const processes = Number(process.argv[2] ?? 500)
const stopped = Number(process.argv[3] ?? 250)

/** Counts the `stat` calls the plugin makes, delegating every other call to the real filesystem. */
const countingStat = (counter: { calls: number }) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, fs => ({
      ...fs,
      stat: (path: string) => {
        counter.calls++
        return fs.stat(path)
      },
    })),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-attention-bench-' })
  const log = path.join(home, 'process.log')
  yield* fs.writeFileString(log, '')
  const counter = { calls: 0 }
  const attention = yield* makeAttention({ home }).pipe(Effect.provide(countingStat(counter)))
  const handle = { current: Effect.never, ready: Effect.never }

  const names = Array.from({ length: processes }, (_, index) => `p${index}`)
  yield* Effect.forEach(names, name => attention.track({ name, log }), { discard: true })
  const gone = path.join(home, 'retired.log')
  yield* Effect.forEach(names.slice(0, stopped), name => attention.track({ name, log: gone }), { discard: true })

  const perPass: Array<number> = []
  for (let pass = 0; pass < 3; pass++) {
    counter.calls = 0
    yield* attention.scan(handle as never)
    perPass.push(counter.calls)
  }
  const ledger = yield* fs.readFileString(path.join(home, 'processes', 'attention.json'))

  return {
    processes,
    stopped,
    statsPerPass: perPass,
    entries: Object.keys(JSON.parse(ledger).entries).length,
  }
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program).then(result => console.log(JSON.stringify(result)))
