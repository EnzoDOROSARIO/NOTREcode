import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { runsPlugin } from '@maocode/runs'
import { runsGet, runsList, runsRecover } from '@maocode/runs/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, Fiber, FileSystem, Layer, Path, Schedule, Schema } from 'effect'
import { TestsRunOutput, testsRun } from '../src/contracts.ts'
import { makeCoordinator } from '../src/coordinator.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live, makeWorkspace } from './cluster.ts'

/**
 * One simulated coordinator lifetime: a new coordinator, kernel, runs journal connection on the same sqlite file, and
 * `workers` in-process workers. Closing its scope is the crash: the coordinator, its sessions and the drive all stop.
 */
const lifetime = Effect.fn('fleet durable lifetime')(function* (input: { readonly db: string; readonly root: string; readonly workers: number }) {
  const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const services = yield* Layer.build(Layer.mergeAll(node({ filename: input.db }), Workspace.layer(input.root), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator }), runsPlugin({ lease: 2_000, heartbeat: 500 })]).pipe(
    Effect.provideContext(services),
  )
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-durable-' })
  yield* Effect.forEach(
    Array.from({ length: input.workers }, (_, index) => `worker-${index + 1}`),
    workerId =>
      Effect.forkScoped(
        Effect.scoped(runWorker({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: path.join(homes, workerId), slots: 1 })),
      ),
    { discard: true },
  )
  yield* coordinator.awaitWorkers(input.workers)
  return kernel
})

describe('a durable tests.run (runs plugin loaded)', () => {
  it.live(
    'survives a coordinator restart: runs.recover resumes it and a shard that finished before is not run again (L10)',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { root, files } = yield* makeWorkspace([
            { name: 'quick', ms: 20 },
            { name: 'slow', ms: 1_000 },
          ])
          const db = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-fleet-db-' }), 'runs.sqlite')
          const input = { workspace: root, files, localSlots: 1, placement: 'remote' as const }

          // Lifetime A: two workers take one shard each; it ends once the quick shard committed and the slow one still runs.
          const committedBeforeCrash = yield* Effect.scoped(
            Effect.gen(function* () {
              const kernel = yield* lifetime({ db, root, workers: 2 })
              const running = yield* Effect.forkChild(kernel.invoke(testsRun, input))
              const detail = yield* kernel.invoke(runsList, { kind: 'tests.run' }).pipe(
                Effect.flatMap(runs => (runs[0] === undefined ? Effect.succeed(undefined) : kernel.invoke(runsGet, { runId: runs[0].runId }))),
                Effect.repeat({
                  until: found => (found?.activities ?? []).some(each => each.name.startsWith('shard:')),
                  schedule: Schedule.spaced('20 millis'),
                }),
              )
              yield* Fiber.interrupt(running)
              return { runId: detail?.runId ?? '', shards: (detail?.activities ?? []).filter(each => each.name.startsWith('shard:')).map(each => each.name) }
            }),
          )
          assert.lengthOf(committedBeforeCrash.shards, 1, 'only the quick shard committed before the crash')

          // Lifetime B: a restarted coordinator with no worker; boot recovery resumes the run from its journal.
          const kernel = yield* lifetime({ db, root, workers: 0 })
          const recovery = yield* kernel.invoke(runsRecover, {})
          assert.deepStrictEqual(
            recovery.resumed.map(run => run.runId),
            [committedBeforeCrash.runId],
          )
          const detail = yield* kernel.invoke(runsGet, { runId: committedBeforeCrash.runId })
          assert.strictEqual(detail.state, 'completed')
          const output = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(TestsRunOutput))(detail.output)
          const ranOn = Object.fromEntries(output.results.map(result => [result.path, result.ranOn]))
          assert.match(ranOn['tests/quick.test.mjs'] ?? '', /^worker-/u, 'the committed shard is replayed from the journal, not run here again')
          assert.strictEqual(ranOn['tests/slow.test.mjs'], 'local', 'the unfinished shard runs here: its worker is gone')
          assert.isTrue(output.results.every(result => result.exitCode === 0))
        }),
      ),
    // Two kernel lifetimes on one sqlite file, two real workers, and the slow test file (1 s of CPU) run in the second.
    20_000,
  )
})
