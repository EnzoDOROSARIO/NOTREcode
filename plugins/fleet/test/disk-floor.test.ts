import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Option, Path } from 'effect'
import { makeCoordinator } from '../src/coordinator.ts'
import type { HostReading } from '../src/host-reading.ts'
import { fleetEnroll, fleetPlugin, fleetRun, fleetWorkers } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'

const gib = 1024 ** 3
const floor = 8 * gib

/**
 * A worker whose disk cannot hold the next run is not a placement: it would take the snapshot, fill the volume and fail
 * somewhere inside the program instead of at admission. The floor is what the coordinator reads off each heartbeat.
 */

/** What a worker reports: a fixed reading, so the test decides the disk instead of the machine it runs on. */
const reports = (freeDiskBytes: number): Effect.Effect<Option.Option<HostReading>> =>
  Effect.succeed(Option.some({ freeDiskBytes, freeMemoryBytes: 4 * gib, sampledAtMs: 0 }))

describe('fleet disk floor', () => {
  it.live(
    'a worker under the free-disk floor is not picked, and fleet.workers shows what each reported',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, minFreeDiskBytes: floor })
          const services = yield* Layer.build(Layer.merge(Workspace.layer('/disk-floor-installation'), ShellJobs.layer))
          const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(services))
          const enrollment = yield* kernel.invoke(fleetEnroll, {})
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-disk-floor-workers-' })
          const join = (workerId: string, reading: Effect.Effect<Option.Option<HostReading>>) =>
            Effect.forkScoped(
              Effect.scoped(
                runWorker({
                  url: enrollment.url,
                  token: enrollment.token,
                  workerId,
                  homeDirectory: path.join(homes, workerId),
                  slots: 1,
                  probe: reading,
                }),
              ),
            )

          yield* join('low', reports(1 * gib))
          yield* coordinator.awaitWorkers(1)

          // The floor is a refusal, not a silent skip: the caller learns which worker and which setting.
          const refused = yield* Effect.result(kernel.invoke(fleetRun, { command: 'echo hi', placement: 'remote' as const }))
          assert.strictEqual(refused._tag, 'Failure')
          if (refused._tag === 'Success') return
          assert.strictEqual(refused.failure._tag, 'PlacementFailed')
          assert.include(refused.failure.message, 'free disk')
          assert.include(refused.failure.message, 'low')
          assert.include(refused.failure.hint, 'fleet.minFreeDiskMb')

          // What each worker reported is readable, and a reading nothing measured stays a dash rather than a zero.
          const rows = yield* kernel.invoke(fleetWorkers, {})
          const low = rows.find(row => row.id === 'low')
          assert.strictEqual(low?.freeDiskBytes, 1 * gib)
          assert.strictEqual(low?.freeMemoryBytes, 4 * gib)

          // A machine with room joins and takes the same call, so the refusal was about that disk and not about the fleet.
          yield* join('roomy', reports(20 * gib))
          yield* coordinator.awaitWorkers(2)
          const roomy = (yield* kernel.invoke(fleetWorkers, {})).find(row => row.id === 'roomy')
          assert.strictEqual(roomy?.freeDiskBytes, 20 * gib)

          const placed = yield* kernel.invoke(fleetRun, { command: 'echo hi', placement: 'remote' as const })
          assert.strictEqual(placed.placement.chosen, 'remote')
          assert.strictEqual(placed.placement.workerId, 'roomy')
          assert.strictEqual(placed.result.ranOn, 'roomy')
          assert.strictEqual(placed.result.stdout, 'hi\n')
        }),
      ),
    15_000,
  )
})
