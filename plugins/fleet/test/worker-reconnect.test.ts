import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Deferred, Effect, Exit, FileSystem, Path, Queue, Ref, Schedule, Scope } from 'effect'
import { makeCoordinator } from '../src/coordinator.ts'
import { fleetDrain, fleetEnroll, fleetPlugin } from '../src/index.ts'
import { joinWorker } from '../src/worker-main.ts'
import { live } from './cluster.ts'

/**
 * A worker that lost its coordinator has to come back by itself: the dogfood (G3) saw a lease expiry, a generation swap
 * and a coordinator kill each leave `mao worker join` exited with no line and `mao fleet workers` empty. Every case here
 * opens a real loopback WebSocket and drains a real worker. 15 s bounds a hang — the reconnect schedule is injected at
 * 10 ms, so nothing waits on a real backoff — and asserts nothing about speed.
 */
const deadline = 15_000

/** A worker home: a real temporary directory, removed with the test. */
const workerHome = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix })
    return path.join(root, 'worker')
  })

describe('fleet worker reconnect', () => {
  it.live(
    'a worker rejoins after its connection ends',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
          // Bound to w1 and spent by this join: the only way back is the rejoin token its Welcome hands out.
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'w1' })
          const home = yield* workerHome('maocode-reconnect-worker-')
          const joins = yield* Ref.make(0)
          const first = yield* Deferred.make<void>()
          const rejoined = yield* Deferred.make<void>()
          const statuses = yield* Queue.unbounded<string>()
          yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'w1', home },
              {
                onJoined: Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(joins, joined => joined + 1)
                  if (count === 1) yield* Deferred.succeed(first, undefined)
                  if (count === 2) yield* Deferred.succeed(rejoined, undefined)
                }),
                onStatus: line => Queue.offer(statuses, line).pipe(Effect.asVoid),
                reconnect: Schedule.spaced('10 millis'),
              },
            ),
          )
          yield* Deferred.await(first).pipe(Effect.timeout('10 seconds'))
          // Drain closes the connection with 1001: the worker's session ends, and nothing tells it to come back but itself.
          yield* kernel.invoke(fleetDrain, { workerId: 'w1', timeoutMs: 0, confirm: true })
          yield* Deferred.await(rejoined).pipe(Effect.timeout('10 seconds'))
          assert.strictEqual(yield* Ref.get(joins), 2, 'the worker joined again on its own')
          const lost = yield* Queue.take(statuses).pipe(Effect.timeout('10 seconds'))
          const back = yield* Queue.take(statuses).pipe(Effect.timeout('10 seconds'))
          assert.include(lost, 'lost the coordinator')
          assert.include(back, 'rejoined')
        }),
      ),
    deadline,
  )

  it.live(
    'a refused rejoin stops with the re-enroll step',
    () =>
      live(
        Effect.gen(function* () {
          // A coordinator in its own scope, so the test can close it and free its port for the one that refuses the rejoin.
          const scope = yield* Scope.make()
          const first = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 }).pipe(Scope.provide(scope))
          const port = Number(first.url.slice(first.url.lastIndexOf(':') + 1))
          const kernel = yield* makeKernel([fleetPlugin({ coordinator: first })])
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'w1' })
          const home = yield* workerHome('maocode-reconnect-refused-')
          const joined = yield* Deferred.make<void>()
          const refusal = yield* Deferred.make<{ readonly hint: string }>()
          yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'w1', home },
              {
                onJoined: Deferred.succeed(joined, undefined).pipe(Effect.asVoid),
                onStatus: () => Effect.void,
                reconnect: Schedule.spaced('10 millis'),
              },
            ).pipe(Effect.catchTag('EnrollmentDenied', denied => Deferred.succeed(refusal, denied).pipe(Effect.asVoid))),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))
          yield* kernel.invoke(fleetDrain, { workerId: 'w1', timeoutMs: 0, confirm: true })
          yield* Scope.close(scope, Exit.void)
          // The coordinator that answers this URL now never issued this worker a rejoin token, so the one it holds is unknown.
          yield* makeCoordinator({ port, leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const denied = yield* Deferred.await(refusal).pipe(Effect.timeout('10 seconds'))
          assert.include(denied.hint, 'mao fleet enroll --worker-id w1')
        }),
      ),
    deadline,
  )
})
