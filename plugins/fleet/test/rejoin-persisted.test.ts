import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Deferred, Effect, Exit, FileSystem, Path, Queue, Ref, Schedule, Scope } from 'effect'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { joinWorker } from '../src/worker-main.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A rejoin token is what lets a worker come back by itself. The dogfood (G16 b, step 10) restarted a coordinator and
 * watched the worker print `lost the coordinator …; reconnecting`, then `enrollment denied: enrollment token unknown or
 * expired`, and stay down: the token lived only in the dead process's memory. Keeping the hashes in the coordinator's
 * data directory is what makes a restart a restart instead of a fleet-wide re-enrollment.
 *
 * A real coordinator, a real daemon over a loopback WebSocket, and a second real coordinator on the port the first one
 * bound; 15 s bounds a hang, and the reconnect schedule is injected at 10 ms so nothing waits on a real backoff.
 */
const deadline = 15_000

describe('fleet rejoin tokens survive a coordinator restart', () => {
  // 15 s: two real coordinators on one port, a real daemon, and a temp state directory it writes through.
  it.live(
    'a worker rejoins a restarted coordinator that keeps its rejoin file',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-rejoin-persisted-' })
          // Under the layout a hosted coordinator uses: `<dataDir>/fleet/rejoin-tokens.json`, a directory that need not exist.
          const rejoinFile = path.join(root, 'data', 'fleet', 'rejoin-tokens.json')
          const home = path.join(root, 'worker')
          // A coordinator in its own scope, so the test can close it — what a restart looks like to a worker — and free its
          // port for the one that has to remember the token its predecessor handed out.
          const scope = yield* Scope.make()
          const first = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, rejoinFile }).pipe(Scope.provide(scope))
          const port = Number(first.url.slice(first.url.lastIndexOf(':') + 1))
          const kernel = yield* makeKernel([fleetPlugin({ coordinator: first })])
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'w1' })
          const joins = yield* Ref.make(0)
          const joined = yield* Deferred.make<void>()
          const rejoined = yield* Deferred.make<void>()
          const statuses = yield* Queue.unbounded<string>()
          /** The rejoin token the first session was handed, as a person would never see it. */
          const handed = yield* Ref.make('')
          yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'w1', home },
              {
                onJoined: Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(joins, count => count + 1)
                  if (count === 1) yield* Deferred.succeed(joined, undefined)
                  if (count === 2) yield* Deferred.succeed(rejoined, undefined)
                }),
                onWelcome: welcome => (welcome.rejoinToken === undefined ? Effect.void : Ref.set(handed, welcome.rejoinToken)),
                onStatus: line => Queue.offer(statuses, line).pipe(Effect.asVoid),
                reconnect: Schedule.spaced('10 millis'),
              },
            ),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))
          const token = yield* Ref.get(handed)
          assert.notStrictEqual(token, '', 'the first session was handed a rejoin token to come back with')
          // The token is on disk as a hash before the coordinator dies, or there is nothing for the next one to admit.
          const kept = yield* fs.readFileString(rejoinFile)
          assert.notInclude(kept, token, 'the file never holds a token in clear')
          yield* Scope.close(scope, Exit.void)

          // Same data directory, same port, empty process state: what `notre serve` restarting looks like to this worker.
          yield* makeTestCoordinator({ port, leaseTtlMs: 10_000, heartbeatMs: 1_000, rejoinFile })
          yield* Deferred.await(rejoined).pipe(Effect.timeout('10 seconds'))
          assert.strictEqual(yield* Ref.get(joins), 2, 'the worker rejoined the coordinator that replaced the one it lost')
          const lost = yield* Queue.take(statuses).pipe(Effect.timeout('10 seconds'))
          const back = yield* Queue.take(statuses).pipe(Effect.timeout('10 seconds'))
          assert.include(lost, 'lost the coordinator')
          assert.include(back, 'rejoined')

          // The spent token is gone and the one the rejoin was handed replaced it, still only as a hash, and only for its owner.
          const after = yield* fs.readFileString(rejoinFile)
          assert.notInclude(after, token, 'a spent token leaves the file')
          assert.include(after, '"workerId":"w1"', 'the file names the worker the token belongs to')
          const mode = (yield* fs.stat(rejoinFile)).mode & 0o777
          assert.strictEqual(mode, 0o600, 'only the coordinator reads which tokens it handed out')
        }),
      ),
    deadline,
  )

  /*
   * The Fleet panel on notre-live showed a join command, the server restarted on a new build before the owner pasted it,
   * and the new process answered `enrollment token unknown or expired`: enrollment tokens lived only in memory.
   */
  it.live(
    'an enrollment token issued before a restart still admits a new machine after it',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-enroll-persisted-' })
          const rejoinFile = path.join(root, 'data', 'fleet', 'rejoin-tokens.json')
          const scope = yield* Scope.make()
          const first = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, rejoinFile }).pipe(Scope.provide(scope))
          const port = Number(first.url.slice(first.url.lastIndexOf(':') + 1))
          const kernel = yield* makeKernel([fleetPlugin({ coordinator: first })])
          const enrollment = yield* kernel.invoke(fleetEnroll, {})
          assert.notInclude(yield* fs.readFileString(rejoinFile), enrollment.token, 'the file never holds a token in clear')
          yield* Scope.close(scope, Exit.void)

          yield* makeTestCoordinator({ port, leaseTtlMs: 10_000, heartbeatMs: 1_000, rejoinFile })
          const joined = yield* Deferred.make<void>()
          yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'mac', home: path.join(root, 'worker') },
              { onJoined: Deferred.succeed(joined, undefined).pipe(Effect.asVoid), reconnect: Schedule.spaced('10 millis') },
            ),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))
        }),
      ),
    deadline,
  )
})
