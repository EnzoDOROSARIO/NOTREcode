import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Option, Path, PubSub, Stream } from 'effect'
import type { HostReading } from '../src/host-reading.ts'
import { type CoordinatorEvent } from '../src/coordinator.ts'
import { fleetEnroll, fleetPlugin, fleetRun, fleetWorkers } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A worker that runs for days must bound its own cache: the start-time prune happened once, so a session that keeps
 * syncing snapshots grows past 2 GiB and 20 run directories until somebody restarts the daemon. Every gc tick runs the
 * same pass again and reports what it dropped, so the coordinator's estimate of what the worker holds follows the
 * worker's own cache instead of drifting.
 */

/** The gc tick this test configures: short enough that one pass lands inside a single command. Not a wait. */
const gcIntervalMs = 20

/** The tick that drops the synced blobs is the point: a zero byte budget makes every blob stale. */
const cache = { maxBytes: 0, maxRuns: 0, gcIntervalMs }

/** A fixed reading with room to spare: this test is about the cache pass, not about how much disk this machine has. */
const roomy: Effect.Effect<Option.Option<HostReading>> = Effect.succeed(
  Option.some({ freeDiskBytes: 64 * 1024 ** 3, freeMemoryBytes: 8 * 1024 ** 3, sampledAtMs: 0 }),
)

/** One workspace file, so the sync carries a blob a pass can remove. */
const makeWorkspaceRoot = Effect.fn('worker cache gc fixture')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cache-gc-' })
  yield* fs.writeFileString(path.join(root, 'note.txt'), 'kept by the snapshot, not by the cache\n')

  return root
})

/** A coordinator and one in-process worker over a real loopback socket, the worker bounded by `cache` above. */
const startOne = Effect.fn('worker cache gc cluster')(function* () {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const setup = yield* Layer.build(Layer.merge(Workspace.layer('/cache-gc-installation'), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(setup))
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-cache-gc-worker-' })
  const blobDirectory = path.join(home, 'worker-1', 'blobs')
  yield* Effect.forkScoped(
    Effect.scoped(
      runWorker({
        url: enrollment.url,
        token: enrollment.token,
        workerId: 'worker-1',
        homeDirectory: path.join(home, 'worker-1'),
        slots: 1,
        cache,
        probe: roomy,
      }),
    ),
  )
  yield* coordinator.awaitWorkers(1)

  return { coordinator, kernel, blobDirectory }
})

describe('a worker trims its cache while it runs', () => {
  // 15 s: a real worker over a loopback socket, one real `sh` command and at least one gc tick, as the drain test pays.
  it.live(
    'a worker trims its cache during a session and the coordinator forgets the blobs it dropped',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startOne()
          const root = yield* makeWorkspaceRoot()
          // Subscribed before the run: the tick that drops the synced blob may land while the command still runs.
          const events = yield* PubSub.subscribe(cluster.coordinator.events)
          const run = yield* cluster.kernel.invoke(fleetRun, { command: 'true', workspace: root, placement: 'remote' })
          assert.strictEqual(run.result.exitCode, 0)
          // No pass during the session means no report: the wait is bounded and fails with its own reason.
          const reports = Stream.fromSubscription(events).pipe(
            Stream.filter((event): event is Extract<CoordinatorEvent, { _tag: 'CacheReported' }> => event._tag === 'CacheReported' && event.removedBlobs > 0),
            Stream.runHead,
            Effect.timeoutOption('10 seconds'),
          )
          // `timeoutOption` nests: Some(the first matching event) or None when nothing came inside the bound.
          const reported = Option.flatten(yield* reports)
          assert.isTrue(Option.isSome(reported), 'no periodic gc report')
          assert.isTrue(Option.getOrThrow(reported).removedBlobs > 0)
          // The worker deleted the blobs it reported, and the coordinator's estimate of what it holds followed.
          const fs = yield* FileSystem.FileSystem
          assert.deepStrictEqual(yield* fs.readDirectory(cluster.blobDirectory), [])
          const workers = yield* cluster.kernel.invoke(fleetWorkers, {})
          assert.deepStrictEqual(
            workers.map(worker => worker.cachedBlobs),
            [0],
          )
        }),
      ),
    15_000,
  )
})
