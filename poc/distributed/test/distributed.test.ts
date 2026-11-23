import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Path, PubSub, Stream } from 'effect'
import type { CoordinatorEvent } from '../src/coordinator.ts'
import { defaultCostModel } from '../src/planner.ts'
import { fleetWorkers, testsPlan, testsRun } from '../src/tests-plugin.ts'
import { runWorker } from '../src/worker.ts'
import { expectedOutput, type FixtureTest, makeWorkspace, platformLayer, startCluster, testPath } from './cluster.ts'

// Wall-clock claims (remote faster than local, tiny-job latency, time to recover from a kill) live in bench/wall-clock.ts.
const tests = (count: number, ms: number, historicalMs?: number): ReadonlyArray<FixtureTest> =>
  Array.from({ length: count }, (_, index) => ({ name: `t${String(index + 1).padStart(2, '0')}`, ms, historicalMs, fails: index === 2 }))

const outcomes = (results: ReadonlyArray<{ readonly path: string; readonly exitCode: number; readonly output: string }>) =>
  results.map(result => `${result.path} ${result.exitCode} ${result.output}`)

const expectedOutcomes = (fixture: ReadonlyArray<FixtureTest>) =>
  Effect.forEach(
    [...fixture].sort((left, right) => left.name.localeCompare(right.name)),
    test => Effect.map(expectedOutput(test), output => `${testPath(test)} ${test.fails ? 1 : 0} ${output}`),
  )

const firstEvent = <T extends CoordinatorEvent['_tag']>(
  subscription: PubSub.Subscription<CoordinatorEvent>,
  tag: T,
  where: (event: Extract<CoordinatorEvent, { _tag: T }>) => boolean,
) =>
  Stream.fromSubscription(subscription).pipe(
    Stream.filter((event): event is Extract<CoordinatorEvent, { _tag: T }> => event._tag === tag),
    Stream.filter(where),
    Stream.runHead,
  )

const live = <A, E, R>(body: Effect.Effect<A, E, R>) => Effect.scoped(body).pipe(Effect.provide(platformLayer))

describe.concurrent('distributed tests.run', () => {
  it.live('workers join with an enrollment token and advertise capabilities; a bad token is denied', () =>
    live(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 2 })
        const workers = yield* cluster.kernel.invoke(fleetWorkers, {})
        assert.deepStrictEqual(workers.map(worker => worker.id).sort(), ['worker-1', 'worker-2'])
        assert.isTrue(workers.every(worker => worker.cpus > 0 && worker.slots === 1 && worker.tools.includes('node')))

        const events = yield* PubSub.subscribe(cluster.coordinator.events)
        const refused = yield* Effect.flip(Effect.scoped(runWorker({ ...cluster.join('intruder'), token: 'forged', slots: 1 })))
        assert.include(refused.message, 'enrollment denied')
        const denied = yield* firstEvent(events, 'EnrollmentDenied', () => true)
        assert.isTrue(denied._tag === 'Some' && denied.value.workerId === 'intruder')
        assert.strictEqual((yield* cluster.kernel.invoke(fleetWorkers, {})).length, 2)
      }),
    ),
  )

  it.live('a tiny job stays local without hashing the workspace, and matches a forced remote run', () =>
    live(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 2 })
        const fixture = tests(1, 10)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
        const run = yield* cluster.kernel.invoke(testsRun, input)
        assert.strictEqual(run.placement.chosen, 'local')
        assert.strictEqual(run.placement.reason, 'local-below-remote-floor')
        assert.isUndefined(run.placement.snapshotId)
        assert.isUndefined(run.placement.remote)
        assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes(fixture))
        assert.isTrue(run.results.every(result => result.ranOn === 'local'))

        const forcedRemote = yield* cluster.kernel.invoke(testsRun, { ...input, placement: 'remote' })
        assert.strictEqual(forcedRemote.placement.reason, 'forced')
        assert.deepStrictEqual(outcomes(forcedRemote.results), outcomes(run.results))
        assert.isTrue(forcedRemote.results.every(result => result.ranOn.startsWith('worker-')))
      }),
    ),
  )

  it.live('a big job (by history) shards across 3 workers and gives the same results as local', () =>
    live(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 3 })
        // The planner sees 3 × 1000 ms of history; the files themselves finish at once, so the run is cheap.
        const fixture = tests(3, 0, 1_000)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
        const remote = yield* cluster.kernel.invoke(testsRun, input)
        assert.strictEqual(remote.placement.chosen, 'remote')
        assert.strictEqual(remote.placement.reason, 'remote-cheaper')
        assert.strictEqual(remote.placement.local.totalMs, 3 * 1_070)
        assert.strictEqual(remote.placement.remote?.shards.length, 3)
        assert.isDefined(remote.placement.snapshotId)
        assert.deepStrictEqual(outcomes(remote.results), yield* expectedOutcomes(fixture))
        assert.deepStrictEqual([...new Set(remote.results.map(result => result.ranOn))].sort(), ['worker-1', 'worker-2', 'worker-3'])

        const local = yield* cluster.kernel.invoke(testsRun, { ...input, localSlots: 3, placement: 'local' })
        assert.strictEqual(local.placement.reason, 'forced')
        assert.deepStrictEqual(outcomes(local.results), outcomes(remote.results))
      }),
    ),
  )

  it.live('a slow link makes the plan stay local after hashing; no eligible worker keeps it local too', () =>
    live(
      Effect.gen(function* () {
        const slowLink = yield* startCluster({ workers: 3, costModel: { ...defaultCostModel, bandwidthBytesPerMs: 1 } })
        const empty = yield* startCluster({ workers: 0 })
        const workspace = yield* makeWorkspace(tests(3, 0, 10))
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
        const plan = yield* slowLink.kernel.invoke(testsPlan, input)
        assert.strictEqual(plan.chosen, 'local')
        assert.strictEqual(plan.reason, 'local-cheaper')
        assert.isDefined(plan.snapshotId)
        assert.isAbove(plan.remote?.transferBytes ?? 0, 0)
        const noWorkers = yield* empty.kernel.invoke(testsPlan, input)
        assert.strictEqual(noWorkers.reason, 'no-eligible-workers')
        assert.include(noWorkers.summary, 'fleet.enroll')
      }),
    ),
  )

  it.live('a second run transfers only the changed and new files', () =>
    live(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 2 })
        const fixture = tests(2, 0)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' as const }
        const first = yield* cluster.kernel.invoke(testsRun, input)
        assert.strictEqual(first.synced.length, 2)
        assert.isTrue(first.synced.every(sync => sync.blobs === 2 + 3))

        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(workspace.root, 'tests', 't01.test.mjs'), '// edited, not committed\n', { flag: 'a' })
        yield* fs.writeFileString(path.join(workspace.root, 'src', 'untracked-helper.mjs'), 'export const helper = 1\n')
        const plan = yield* cluster.kernel.invoke(testsPlan, input)
        const second = yield* cluster.kernel.invoke(testsRun, input)
        assert.deepStrictEqual(
          second.synced.map(sync => sync.blobs),
          [2, 2],
        )
        assert.strictEqual(
          second.synced.reduce((total, sync) => total + sync.bytes, 0),
          plan.remote?.transferBytes ?? 0,
        )
        assert.deepStrictEqual(outcomes(second.results), yield* expectedOutcomes(fixture))
      }),
    ),
  )

  // 4 s: the only test that boots a worker as its own OS process (~0.5 s, more under load) and then waits out a lease.
  it.live(
    'kill -9 of a worker process mid-shard: its lease expires, the shard is rescheduled, the result is still correct',
    () =>
      live(
        Effect.gen(function* () {
          // Heartbeat 50 ms vs lease 400 ms: a live worker would have to miss 7 heartbeats in a row to be declared lost.
          const cluster = yield* startCluster({ workers: 1, processes: 1, leaseTtlMs: 400, heartbeatMs: 50 })
          const fixture = tests(4, 100)
          const workspace = yield* makeWorkspace(fixture)
          const victim = cluster.processes[0]
          assert.isDefined(victim)
          if (victim === undefined) return
          const events = yield* PubSub.subscribe(cluster.coordinator.events)
          const dispatched = yield* PubSub.subscribe(cluster.coordinator.events)

          const running = yield* Effect.forkChild(
            cluster.kernel.invoke(testsRun, { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' }),
          )
          yield* firstEvent(dispatched, 'ShardDispatched', event => event.workerId === victim.workerId)
          yield* victim.kill('SIGKILL')
          const run = yield* Fiber.join(running)

          const lost = (yield* PubSub.takeUpTo(events, 1_000)).find(event => event._tag === 'WorkerLost')
          assert.strictEqual(lost?._tag === 'WorkerLost' ? lost.workerId : undefined, victim.workerId)
          assert.isTrue(lost?._tag === 'WorkerLost' && lost.reason.startsWith('lease expired'))
          assert.strictEqual(run.rescheduledShards, 1)
          assert.strictEqual(run.ranLocallyAfterLoss, 0)
          assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes(fixture))
          assert.isTrue(run.results.every(result => result.ranOn === 'worker-1'))
        }),
      ),
    4_000,
  )
})
