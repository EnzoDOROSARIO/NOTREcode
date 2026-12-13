/**
 * What `plugins.list` and `onboarding.status` cost through the local kernel, the two reads the Plugins page, `notre
 * doctor` and the onboarding card make; run it with `--cpu-prof` to see where.
 *
 *   node verification/bench/recompute/plugins-list.ts [project=.] [runs=10]
 *
 * One runtime on a temp home with `project` as its project and the config built-in; the first call of each is not timed.
 * JSON line, no timing assertion.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { connectLocal } from '../../../packages/sdk/src/index.ts'

const project = globalThis.process.argv[2] ?? '.'
const runs = Number(globalThis.process.argv[3] ?? 10)

const median = (values: Array<number>) => Math.round((values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0) * 10) / 10

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-plugins-list-' })
  const client = connectLocal({ home: path.join(root, 'home'), project: path.resolve(project), scripted: [], config: true })
  const timings = { 'plugins.list': new Array<number>(), 'onboarding.status': new Array<number>() }
  yield* Effect.ensuring(
    Effect.promise(async () => {
      for (const [operation, samples] of Object.entries(timings)) {
        await client.call(operation, {})
        for (let run = 0; run < runs; run++) {
          const start = performance.now()
          await client.call(operation, {})
          samples.push(performance.now() - start)
        }
      }
    }),
    Effect.promise(() => client.close()),
  )
  console.log(JSON.stringify(Object.fromEntries(Object.entries(timings).map(([operation, samples]) => [operation, median(samples)]))))
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

Effect.runPromise(program)
