// Wall-clock claims the tests deliberately do not assert: remote vs local for a big job, the tiny-job latencies the
// remote floor avoids, and how long a run takes to recover from kill -9. Workers are separate OS processes here.
// Run: node plugins/fleet/bench/wall-clock.ts   (results for this machine belong in the README's Measured section)
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Effect, Fiber, PubSub, Stream } from 'effect'
import { testsRun } from '../src/index.ts'
import { type FixtureTest, makeWorkspace, platformLayer, startCluster } from '../test/cluster.ts'

const tests = (count: number, ms: number): ReadonlyArray<FixtureTest> =>
  Array.from({ length: count }, (_, index) => ({ name: `t${String(index + 1).padStart(2, '0')}`, ms, fails: index === 2 }))
const median = (values: ReadonlyArray<number>) => Math.round([...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0)

const tinyJob = Effect.scoped(
  Effect.gen(function* () {
    const cluster = yield* startCluster({ workers: 0, processes: 3 })
    const workspace = yield* makeWorkspace(tests(1, 10))
    const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
    // The first spawn after booting worker processes pays cold-start noise; compare warm medians.
    yield* cluster.kernel.invoke(testsRun, { ...input, placement: 'remote' })
    const local = yield* Effect.forEach([1, 2, 3, 4, 5], () => cluster.kernel.invoke(testsRun, input))
    const remote = yield* Effect.forEach([1, 2, 3, 4, 5], () => cluster.kernel.invoke(testsRun, { ...input, placement: 'remote' }))
    const placement = local[0]?.placement
    console.log(
      `tiny job (1 × 10 ms, warm medians of 5): ${placement?.reason}; local ${median(local.map(run => run.wallMs))} ms (est ${Math.round(placement?.local.totalMs ?? 0)}, remote floor ${Math.round(placement?.remoteFloorMs ?? 0)}), forced remote ${median(remote.map(run => run.wallMs))} ms (blobs cached)`,
    )
  }),
)

const bigJob = Effect.scoped(
  Effect.gen(function* () {
    const cluster = yield* startCluster({ workers: 0, processes: 3 })
    const workspace = yield* makeWorkspace(tests(12, 200))
    const input = { workspace: workspace.root, files: workspace.files, localSlots: 1 }
    const remote = yield* cluster.kernel.invoke(testsRun, input)
    const local = yield* cluster.kernel.invoke(testsRun, { ...input, placement: 'local' })
    console.log(
      `big job (12 × 200 ms, 3 worker processes): ${remote.placement.reason}; remote ${Math.round(remote.wallMs)} ms (est ${Math.round(remote.placement.remote?.totalMs ?? 0)}), local ${Math.round(local.wallMs)} ms (est ${Math.round(local.placement.local.totalMs)}), ${(local.wallMs / remote.wallMs).toFixed(1)}× faster`,
    )
  }),
)

const workerLoss = Effect.scoped(
  Effect.gen(function* () {
    const cluster = yield* startCluster({ workers: 0, processes: 3, leaseTtlMs: 500, heartbeatMs: 100 })
    const workspace = yield* makeWorkspace(tests(9, 250))
    const victim = cluster.processes[1]
    if (victim === undefined) return
    const events = yield* PubSub.subscribe(cluster.coordinator.events)
    const running = yield* Effect.forkChild(
      cluster.kernel.invoke(testsRun, { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' }),
    )
    yield* Stream.fromSubscription(events).pipe(
      Stream.filter(event => event._tag === 'ShardDispatched' && event.workerId === victim.workerId),
      Stream.runHead,
    )
    yield* Effect.sleep(150)
    const killedAt = performance.now()
    yield* victim.kill('SIGKILL')
    const run = yield* Fiber.join(running)
    console.log(
      `worker loss (9 × 250 ms, lease 500 ms, heartbeat 100 ms, kill -9 150 ms into a shard): finished ${Math.round(performance.now() - killedAt)} ms after the kill, total ${Math.round(run.wallMs)} ms, ${run.rescheduledShards} shard rescheduled`,
    )
  }),
)

Effect.all([tinyJob, bigJob, workerLoss], { discard: true }).pipe(Effect.provide(platformLayer), NodeRuntime.runMain)
