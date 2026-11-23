import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Path, PubSub, Stream } from 'effect'
import type { CoordinatorEvent } from '../src/coordinator.ts'
import { fleetWorkers, testsPlan, testsRun } from '../src/tests-plugin.ts'
import { spawnWorkerProcess } from '../src/worker-process.ts'
import { expectedOutput, type FixtureTest, makeWorkspace, platformLayer, startCluster, testPath } from './cluster.ts'

const tests = (count: number, ms: number): ReadonlyArray<FixtureTest> =>
  Array.from({ length: count }, (_, index) => ({ name: `t${String(index + 1).padStart(2, '0')}`, ms, fails: index === 2 }))

const outcomes = (results: ReadonlyArray<{ readonly path: string; readonly exitCode: number; readonly output: string }>) =>
  results.map(result => `${result.path} ${result.exitCode} ${result.output}`)

const expectedOutcomes = (fixture: ReadonlyArray<FixtureTest>) =>
  Effect.forEach(
    [...fixture].sort((left, right) => left.name.localeCompare(right.name)),
    test => Effect.map(expectedOutput(test), output => `${testPath(test)} ${test.fails ? 1 : 0} ${output}`),
  )

const firstEvent = <T extends CoordinatorEvent['_tag']>(
  events: PubSub.PubSub<CoordinatorEvent>,
  tag: T,
  where: (event: Extract<CoordinatorEvent, { _tag: T }>) => boolean,
) =>
  Effect.flatMap(PubSub.subscribe(events), subscription =>
    Stream.fromSubscription(subscription).pipe(
      Stream.filter((event): event is Extract<CoordinatorEvent, { _tag: T }> => event._tag === tag),
      Stream.filter(where),
      Stream.runHead,
    ),
  )

describe('distributed tests.run', () => {
  it.live('workers join with an enrollment token and advertise capabilities; a bad token is denied', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 2 })
        const workers = yield* cluster.kernel.invoke(fleetWorkers, {})
        assert.deepStrictEqual(workers.map(worker => worker.id).sort(), ['worker-1', 'worker-2'])
        assert.isTrue(workers.every(worker => worker.cpus > 0 && worker.tools.includes('node')))

        const denied = yield* Effect.forkChild(firstEvent(cluster.coordinator.events, 'EnrollmentDenied', () => true))
        yield* Effect.sleep(10)
        const path = yield* Path.Path
        yield* spawnWorkerProcess({ url: cluster.coordinator.url, token: 'forged', workerId: 'intruder', homeDirectory: path.join(cluster.homes, 'intruder') })
        const event = yield* Fiber.join(denied)
        assert.isTrue(event._tag === 'Some' && event.value.workerId === 'intruder')
        assert.strictEqual((yield* cluster.kernel.invoke(fleetWorkers, {})).length, 2)
      }),
    ).pipe(Effect.provide(platformLayer)),
  )

  it.live('a tiny job stays local without hashing the workspace', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 3 })
        const fixture = tests(1, 10)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
        // The first spawn after booting three worker processes pays cold-start noise; compare warm medians.
        yield* cluster.kernel.invoke(testsRun, { ...input, placement: 'remote' })
        const runs = yield* Effect.forEach([1, 2, 3], () => cluster.kernel.invoke(testsRun, input))
        const forcedRemotes = yield* Effect.forEach([1, 2, 3], () => cluster.kernel.invoke(testsRun, { ...input, placement: 'remote' }))
        const median = (values: ReadonlyArray<number>) => [...values].sort((left, right) => left - right)[1] ?? Infinity
        const run = runs[0]
        const forcedRemote = forcedRemotes[0]
        assert.isDefined(run)
        assert.isDefined(forcedRemote)
        if (run === undefined || forcedRemote === undefined) return
        const localMs = median(runs.map(each => each.wallMs))
        const remoteMs = median(forcedRemotes.map(each => each.wallMs))
        assert.strictEqual(run.placement.chosen, 'local')
        assert.strictEqual(run.placement.reason, 'local-below-remote-floor')
        assert.isUndefined(run.placement.snapshotId)
        assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes(fixture))
        assert.isTrue(run.results.every(result => result.ranOn === 'local'))
        assert.deepStrictEqual(outcomes(forcedRemote.results), outcomes(run.results))
        // Wall-clock comparison is reported, not asserted: the ~15 ms margin is noise on a loaded machine. The claim under test is the planner's decision.
        console.log(
          `tiny job (1 × 10 ms, warm medians of 3): local ${Math.round(localMs)} ms (est ${Math.round(run.placement.local.totalMs)}, remote floor ${Math.round(run.placement.remoteFloorMs ?? 0)}), forced remote ${Math.round(remoteMs)} ms (blobs cached)`,
        )
      }),
    ).pipe(Effect.provide(platformLayer)),
  )

  it.live('a big job shards across 3 worker processes, is faster than local, and gives the same results', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 3 })
        const fixture = tests(12, 200)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
        const plan = yield* cluster.kernel.invoke(testsPlan, input)
        assert.strictEqual(plan.chosen, 'remote')
        assert.strictEqual(plan.reason, 'remote-cheaper')
        assert.strictEqual(plan.remote?.shards.length, 3)
        assert.isTrue((plan.remote?.totalMs ?? Infinity) < plan.local.totalMs)

        const remote = yield* cluster.kernel.invoke(testsRun, input)
        const local = yield* cluster.kernel.invoke(testsRun, { ...input, placement: 'local' })
        assert.strictEqual(remote.placement.chosen, 'remote')
        assert.deepStrictEqual(outcomes(remote.results), yield* expectedOutcomes(fixture))
        assert.deepStrictEqual(outcomes(local.results), outcomes(remote.results))
        assert.deepStrictEqual([...new Set(remote.results.map(result => result.ranOn))].sort(), ['worker-1', 'worker-2', 'worker-3'])
        assert.isBelow(remote.wallMs, local.wallMs)
        console.log(
          `big job (12 × 200 ms): remote ${Math.round(remote.wallMs)} ms (est ${Math.round(plan.remote?.totalMs ?? 0)}), local ${Math.round(local.wallMs)} ms (est ${Math.round(plan.local.totalMs)})`,
        )
      }),
    ).pipe(Effect.provide(platformLayer)),
  )

  it.live('a second run transfers only the changed and new files', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 3 })
        const fixture = tests(6, 20)
        const workspace = yield* makeWorkspace(fixture)
        const input = { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' as const }
        const first = yield* cluster.kernel.invoke(testsRun, input)
        assert.strictEqual(first.synced.length, 3)
        assert.isTrue(first.synced.every(sync => sync.blobs === 6 + 3))

        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(workspace.root, 'tests', 't01.test.mjs'), '// edited, not committed\n', { flag: 'a' })
        yield* fs.writeFileString(path.join(workspace.root, 'src', 'untracked-helper.mjs'), 'export const helper = 1\n')
        const plan = yield* cluster.kernel.invoke(testsPlan, input)
        const changedBytes = plan.remote?.transferBytes ?? 0
        const second = yield* cluster.kernel.invoke(testsRun, input)
        assert.deepStrictEqual(
          second.synced.map(sync => sync.blobs),
          [2, 2, 2],
        )
        assert.strictEqual(
          second.synced.reduce((total, sync) => total + sync.bytes, 0),
          changedBytes,
        )
        assert.deepStrictEqual(outcomes(second.results), yield* expectedOutcomes(fixture))
        console.log(
          `delta sync: first ${first.synced.map(sync => sync.bytes).join('/')} B per worker, second ${second.synced.map(sync => sync.bytes).join('/')} B`,
        )
      }),
    ).pipe(Effect.provide(platformLayer)),
  )

  it.live('kill -9 of a worker mid-shard: its lease expires, the shard is rescheduled, the result is still correct', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 3, leaseTtlMs: 500 })
        const fixture = tests(9, 250)
        const workspace = yield* makeWorkspace(fixture)
        const subscription = yield* PubSub.subscribe(cluster.coordinator.events)
        const victim = cluster.workers[1]
        assert.isDefined(victim)
        if (victim === undefined) return

        const running = yield* Effect.forkChild(
          cluster.kernel.invoke(testsRun, { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' }),
        )
        yield* firstEvent(cluster.coordinator.events, 'ShardDispatched', event => event.workerId === victim.workerId)
        yield* Effect.sleep(150)
        const killedAt = performance.now()
        yield* victim.kill('SIGKILL')
        const run = yield* Fiber.join(running)

        const events = yield* PubSub.takeUpTo(subscription, 1_000)
        const lost = events.find(event => event._tag === 'WorkerLost')
        assert.strictEqual(lost?._tag === 'WorkerLost' ? lost.workerId : undefined, victim.workerId)
        assert.isTrue(lost?._tag === 'WorkerLost' && lost.reason.startsWith('lease expired'))
        assert.strictEqual(run.rescheduledShards, 1)
        assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes(fixture))
        assert.isFalse(run.results.some(result => result.ranOn === victim.workerId))
        console.log(`worker loss: run finished ${Math.round(performance.now() - killedAt)} ms after kill -9, total ${Math.round(run.wallMs)} ms`)
      }),
    ).pipe(Effect.provide(platformLayer)),
  )
})
