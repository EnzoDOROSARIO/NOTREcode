import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { leftoversPlugin } from '@maocode/leftovers'
import { leftoversList, leftoversRemove } from '@maocode/leftovers/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Option, Path, PubSub } from 'effect'
import { type Coordinator, type WorkerInfo, makeCoordinator } from '../src/coordinator.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'

/**
 * A run's materialized snapshot is meant to go when the run ends: `tests.run` sends a `Release`, and the worker deletes
 * the directory. A coordinator that is lost, or a `Release` that never arrives, leaves that directory on the worker with
 * nothing running in it — invisible to an installation-wide leftovers scan, which only ever looks at this machine. The
 * worker reports what it holds on every cache pass, so the fleet can list those directories as `worker-run` leftovers and
 * ask the worker to delete one; its own next report confirms.
 */

/** The gc tick this test configures: short enough that a report lands inside one operation. Not a wait. */
const gcIntervalMs = 20

/** A fixed reading with room to spare: this test is about a leftover directory, not about how much disk this machine has. */
const roomy = Effect.succeed(Option.some({ freeDiskBytes: 64 * 1024 ** 3, freeMemoryBytes: 8 * 1024 ** 3, sampledAtMs: 0 }))

/** The runs one live worker reported holding: what the scan reads, so a wait is on the worker's own word. */
const reportedRuns = (worker: WorkerInfo) => worker.runs.map(run => [run.snapshotId, run.active] as const)

/**
 * Waits for the cache reports the coordinator publishes until `done` holds over the workers it lists. A report is the
 * signal (no sleep, no poll): the worker's cache pass sends one per gc tick while the session is up.
 */
const awaitCacheReports = (coordinator: Coordinator, done: (workers: ReadonlyArray<WorkerInfo>) => boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* PubSub.subscribe(coordinator.events)
      const settled = Effect.gen(function* () {
        let workers = yield* coordinator.liveWorkers
        while (!done(workers)) {
          const event = yield* PubSub.take(events)
          if (event._tag === 'CacheReported') workers = yield* coordinator.liveWorkers
        }
        return workers
      })
      return yield* Effect.timeout(settled, '10 seconds')
    }),
  )

/** A workspace holding one test file, so the shard that runs here has something to run and its directory to stay in. */
const makeWorkspaceRoot = Effect.fn('worker leftovers fixture')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-leftovers-' })
  yield* fs.makeDirectory(path.join(root, 'tests'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'tests', 'one.test.mjs'), "console.log('ok one')\n")
  return root
})

describe('leftovers kind worker-run', () => {
  // 15 s: a real worker over a loopback socket, one real shard, and at least two gc reports, as the cache gc test pays.
  it.live(
    "a worker's idle run directory is a leftover and removing it releases it",
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const setup = yield* Layer.build(Layer.merge(Workspace.layer('/worker-leftovers-installation'), ShellJobs.layer))
          const kernel = yield* makeKernel([toolsCorePlugin(), leftoversPlugin({ kinds: ['worker-run'] }), fleetPlugin({ coordinator })]).pipe(
            Effect.provide(setup),
          )
          const enrollment = yield* kernel.invoke(fleetEnroll, {})
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-worker-leftovers-worker-' })
          const home = path.join(homes, 'worker-1')
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url: enrollment.url,
                token: enrollment.token,
                workerId: 'worker-1',
                homeDirectory: home,
                slots: 1,
                cache: { gcIntervalMs },
                probe: roomy,
              }),
            ),
          )
          yield* coordinator.awaitWorkers(1)

          const root = yield* makeWorkspaceRoot()
          const snapshot = yield* takeSnapshot(root)
          // The coordinator that planned this run is gone from here on: no `Release` follows the shard.
          yield* coordinator.syncSnapshot('worker-1', snapshot)
          const results = yield* coordinator.runShard({ workerId: 'worker-1', snapshotId: snapshot.id, shard: 0, attempt: 0, files: ['tests/one.test.mjs'] })
          assert.deepStrictEqual(
            results.map(result => result.exitCode),
            [0],
          )
          const runDirectory = path.join(home, 'runs', snapshot.id)
          assert.isTrue(yield* fs.exists(runDirectory))

          // The worker's own report is what lists it, and only once nothing runs in it: idle is the leftover.
          const workers = yield* awaitCacheReports(coordinator, live =>
            live.some(worker => reportedRuns(worker).some(([id, active]) => id === snapshot.id && !active)),
          )
          const idle = workers.find(worker => worker.id === 'worker-1')
          assert.deepStrictEqual(idle === undefined ? [] : reportedRuns(idle), [[snapshot.id, false]])

          const id = `worker-run:worker-1/${snapshot.id}`
          const listed = yield* kernel.invoke(leftoversList, { kinds: ['worker-run'], olderThanDays: 0 })
          assert.deepStrictEqual(
            listed.kinds.map(report => [report.kind, report.state, report.count]),
            [['worker-run', 'ok', 1]],
          )
          assert.deepStrictEqual(
            listed.items.map(item => [item.id, item.kind, item.title, item.removable, item.blocker]),
            [[id, 'worker-run', `run directory ${snapshot.id} on worker-1`, true, null]],
          )

          const removed = yield* kernel.invoke(leftoversRemove, { ids: [id], olderThanDays: 0, confirm: true })
          assert.deepStrictEqual(removed.outcomes, [{ id, removed: true, message: 'Asked worker-1 to delete it; its next cache report confirms.' }])

          // Removal asks the worker; its next report is the proof that the directory is gone.
          const after = yield* awaitCacheReports(coordinator, live =>
            live.every(worker => reportedRuns(worker).every(([snapshotId]) => snapshotId !== snapshot.id)),
          )
          assert.deepStrictEqual(
            after.map(worker => worker.runs.length),
            [0],
          )
          assert.isFalse(yield* fs.exists(runDirectory))
          assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['worker-run'], olderThanDays: 0 })).items, [])
        }),
      ),
    15_000,
  )
})
