import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, PubSub, Stream } from 'effect'
import type { CoordinatorEvent } from '../src/coordinator.ts'
import { testsRun } from '../src/index.ts'
import { expectedOutput, type FixtureTest, live, makeWorkspace, startCluster, testPath } from './cluster.ts'

/**
 * The one cross-process claim: a worker killed with SIGKILL loses its socket, which the kernel closes, so the coordinator
 * ends its session at once (since 1def2ad9b a closed connection marks the worker lost; the lease covers only a worker that
 * freezes with its socket open), its shard goes back in the queue, a live worker runs it, and the results are still
 * correct.
 */
const tests: ReadonlyArray<FixtureTest> = Array.from({ length: 4 }, (_, index) => ({
  name: `t${String(index + 1).padStart(2, '0')}`,
  ms: 100,
  fails: index === 2,
}))

const outcomes = (results: ReadonlyArray<{ readonly path: string; readonly exitCode: number; readonly output: string }>) =>
  results.map(result => `${result.path} ${result.exitCode} ${result.output}`)

const expectedOutcomes = Effect.forEach(
  [...tests].sort((left, right) => left.name.localeCompare(right.name)),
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

describe('fleet worker loss', () => {
  // 8 s: the only test that boots a worker as its own OS process (~0.5 s, more under load) and then waits out a lease.
  it.live(
    'kill -9 of a worker process mid-shard: its closed connection ends the session, the shard is rescheduled, the result is still correct',
    () =>
      live(
        Effect.gen(function* () {
          // Heartbeat 50 ms vs lease 400 ms: a live worker would have to miss 7 heartbeats in a row to be declared lost.
          const cluster = yield* startCluster({ workers: 1, processes: 1, leaseTtlMs: 400, heartbeatMs: 50 })
          const workspace = yield* makeWorkspace(tests)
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
          assert.strictEqual(lost?._tag === 'WorkerLost' ? lost.reason : undefined, `worker ${victim.workerId} closed its connection`)
          assert.strictEqual(run.rescheduledShards, 1)
          assert.strictEqual(run.ranLocallyAfterLoss, 0)
          assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes)
          assert.isTrue(run.results.every(result => result.ranOn === 'worker-1'))
        }),
      ),
    8_000,
  )
})
