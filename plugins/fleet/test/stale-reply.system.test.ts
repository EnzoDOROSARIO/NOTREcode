import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Option, PubSub, Stream } from 'effect'
import type { CoordinatorEvent } from '../src/coordinator.ts'
import { testsRun } from '../src/index.ts'
import { expectedOutput, type FixtureTest, live, makeWorkspace, startCluster, testPath } from './cluster.ts'

/**
 * F4: a worker that is frozen rather than killed keeps its socket open. Its lease expires anyway (a socket close is
 * deliberately not trusted as the failure signal), its shard goes back to the pull queue, a live worker runs it, and the
 * frozen worker's answer, once resumed, commits nothing: exactly one result per test file, all from the live worker.
 *
 * The 800 ms test files are long enough that the shard is still in flight when the freeze lands, and the fixture's
 * durations are real busy-wait, so a fast machine cannot finish one behind the coordinator's back.
 */
const tests: ReadonlyArray<FixtureTest> = Array.from({ length: 4 }, (_, index) => ({
  name: `t${String(index + 1).padStart(2, '0')}`,
  ms: 800,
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
    Effect.map(Option.getOrThrow),
  )

/**
 * SIGSTOP and SIGCONT carry no message: the signal state of the foreign process is the only way to freeze and resume it.
 * A refused send means the process already exited.
 */
const signal = (pid: number, name: 'SIGSTOP' | 'SIGCONT') => Effect.try(() => process.kill(pid, name)).pipe(Effect.ignore)

describe('fleet stale reply', () => {
  // 15 s: the only test that boots a worker as its own OS process (~0.5 s, more under load), waits out a 400 ms lease,
  // runs the shard's 800 ms fixture twice and then waits for the resumed worker to rejoin.
  it.live(
    'SIGSTOP a worker mid-shard, another worker finishes the shard after the lease expires, SIGCONT: exactly one result, committed by the live worker',
    () =>
      live(
        Effect.gen(function* () {
          // Heartbeat 50 ms vs lease 400 ms: a live worker would have to miss 7 heartbeats in a row to be declared lost.
          const cluster = yield* startCluster({ workers: 1, processes: 1, leaseTtlMs: 400, heartbeatMs: 50 })
          const workspace = yield* makeWorkspace(tests)
          const victim = cluster.processes[0]
          assert.isDefined(victim)
          if (victim === undefined) return
          const lost = yield* PubSub.subscribe(cluster.coordinator.events)
          const dispatched = yield* PubSub.subscribe(cluster.coordinator.events)
          const log = yield* PubSub.subscribe(cluster.coordinator.events)
          const rejoined = yield* PubSub.subscribe(cluster.coordinator.events)

          const running = yield* Effect.forkChild(
            cluster.kernel.invoke(testsRun, { workspace: workspace.root, files: workspace.files, localSlots: 1, placement: 'remote' }),
          )
          // A frozen worker process must never outlive the test, whatever the assertions do.
          yield* Effect.ensuring(
            Effect.gen(function* () {
              yield* firstEvent(dispatched, 'ShardDispatched', event => event.workerId === victim.workerId)
              yield* signal(victim.pid, 'SIGSTOP')
              // The lease expiry is the signal, not a clock: the coordinator declares the frozen worker lost.
              const declared = yield* firstEvent(lost, 'WorkerLost', event => event.workerId === victim.workerId)
              assert.isTrue(declared.reason.startsWith('lease expired'))
              const run = yield* Fiber.join(running)

              // One result per test file, all of them from the worker that stayed alive.
              assert.strictEqual(run.rescheduledShards, 1)
              assert.strictEqual(run.ranLocallyAfterLoss, 0)
              assert.strictEqual(run.results.length, tests.length)
              assert.deepStrictEqual(run.results.map(result => result.path).sort(), tests.map(testPath).sort())
              assert.isTrue(run.results.every(result => result.ranOn === 'worker-1'))
              assert.deepStrictEqual(outcomes(run.results), yield* expectedOutcomes)

              // Resuming the frozen worker cannot bring back the generation it was fenced from: its connection is gone, so
              // the daemon joins again as a new session (`notre worker join` reconnects, 0878a0eb1) rather than answering
              // anything on the old one. That rejoin is the event, so nothing below waits on time.
              yield* signal(victim.pid, 'SIGCONT')
              yield* firstEvent(rejoined, 'WorkerJoined', event => event.workerId === victim.workerId)

              // Fencing: between its loss and its rejoin the resumed worker settles nothing, so the coordinator records
              // nothing for it but the rejoin. The frame is dropped at the coordinator's lost-session guard, which is why
              // this asserts the fence and not the `StaleReplyRejected` event the README promises for this case (plans/17 F4).
              const received = yield* PubSub.takeUpTo(log, 1_024)
              const lostAt = received.findIndex(event => event._tag === 'WorkerLost' && event.workerId === victim.workerId)
              assert.isAtLeast(lostAt, 0)
              const afterLoss = received.slice(lostAt + 1).filter(event => 'workerId' in event && event.workerId === victim.workerId)
              const rejoinedAt = afterLoss.findIndex(event => event._tag === 'WorkerJoined')
              assert.deepStrictEqual(afterLoss.slice(0, rejoinedAt + 1), [{ _tag: 'WorkerJoined', workerId: victim.workerId }])
            }),
            signal(victim.pid, 'SIGCONT'),
          )
        }),
      ),
    15_000,
  )
})
