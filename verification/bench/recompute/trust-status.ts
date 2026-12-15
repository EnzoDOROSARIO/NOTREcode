/**
 * What one `trust.status` costs on a real project, and what a burst of concurrent callers costs: `config.get`,
 * `profiles.list`, `runtime.info`, `plugins.list` and `onboarding.status` each ask it, and opening the web page fires a
 * dozen of them at once.
 *
 *   node verification/bench/recompute/trust-status.ts [project=.] [runs=20] [burst=12]
 *
 * Times `runs` sequential calls (median) and `runs` bursts of `burst` concurrent calls (median wall per burst) on a
 * temp home, with the project untouched. JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { makeProjectTrust } from '../../../packages/runtime/src/trust.ts'

const project = process.argv[2] ?? '.'
const runs = Number(process.argv[3] ?? 20)
const burst = Number(process.argv[4] ?? 12)

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0)
}
const round = (value: number) => Math.round(value * 100) / 100

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-trust-bench-' })
  const trust = yield* makeProjectTrust({ home, policy: { default: 'ask', reaskOnChange: true } })
  const first = yield* trust.status(project)
  const sequential: Array<number> = []
  for (let run = 0; run < runs; run++) {
    const start = performance.now()
    yield* trust.status(project)
    sequential.push(performance.now() - start)
  }
  const bursts: Array<number> = []
  for (let run = 0; run < runs; run++) {
    const start = performance.now()
    yield* Effect.forEach(Array.from({ length: burst }), () => trust.status(project), { concurrency: 'unbounded', discard: true })
    bursts.push(performance.now() - start)
  }
  console.log(
    JSON.stringify({
      project: first.project,
      files: first.loads.files.length,
      sequentialMedianMs: round(median(sequential)),
      burst,
      burstMedianMs: round(median(bursts)),
    }),
  )
}).pipe(Effect.scoped, Effect.provide(Digest.layerWebCrypto), Effect.provide(NodeServices.layer))

Effect.runPromise(program)
