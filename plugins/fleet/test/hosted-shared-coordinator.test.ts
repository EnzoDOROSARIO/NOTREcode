import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Deferred, Effect, Exit, FileSystem } from 'effect'
import { Socket } from 'effect/socket'
import { fleetEnroll, fleetWorkers } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'
import { hostedTestFleetPlugin } from '../src/testing.ts'

/** One worker joins over loopback and survives a reload that swaps the hosted plugin value: the budget only bounds a hung run. */
const deadline = 30_000

/** A connect attempt on a listener nobody serves: the handshake is refused, and a listener that answers never sends a frame unprompted. */
const firstFrame = (url: string) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(url)
    const pull = yield* Socket.readerString(socket)
    return yield* pull
  }).pipe(Effect.scoped)

/** The port a `fleet.enroll` url names, which is the one the running coordinator listens on. */
const portOf = (url: string) => Number(url.slice(url.lastIndexOf(':') + 1))

describe('a hosted coordinator shared across plugin values', () => {
  it.live(
    'a new hosted plugin pinned to the port the old one holds keeps the listener and the joined worker',
    () =>
      live(
        Effect.gen(function* () {
          // What `notre config set fleet.listen '<the port it already holds>'` does: a new plugin value, same listener.
          const options = { listen: { host: '127.0.0.1', port: 0 }, leaseTtlMs: 10_000, heartbeatMs: 1_000 }
          const kernel = yield* makeKernel([hostedTestFleetPlugin(options)])
          const enrollment = yield* kernel.invoke(fleetEnroll, {})

          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-hosted-worker-' })
          const joined = yield* Deferred.make<void>()
          const joins = { count: 0 }
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url: enrollment.url,
                token: enrollment.token,
                workerId: 'hosted-1',
                homeDirectory: home,
                onJoined: Effect.sync(() => {
                  joins.count += 1
                }).pipe(Effect.andThen(Deferred.succeed(joined, undefined))),
              }),
            ),
          )
          yield* Deferred.await(joined)

          // Pinned to the port the running coordinator already holds, which is the case the dogfood hit with EADDRINUSE.
          const pinned = hostedTestFleetPlugin({ ...options, listen: { host: '127.0.0.1', port: portOf(enrollment.url) } })
          // Strict, so a setup that cannot bind fails the reload here instead of committing a generation without `fleet`.
          yield* kernel.reload([pinned], { strict: true })

          assert.strictEqual(
            (yield* kernel.invoke(fleetEnroll, {})).url,
            enrollment.url,
            'the pinned plugin value serves another url: it bound a second listener instead of reusing the running one',
          )
          assert.deepStrictEqual(
            (yield* kernel.invoke(fleetWorkers, {})).map(worker => worker.id),
            ['hosted-1'],
            'the pinned plugin value sees no worker: its coordinator is not the one the worker joined',
          )
          assert.strictEqual(joins.count, 1, 'the worker rejoined: the reload dropped its connection instead of keeping it')

          yield* kernel.reload([])
          const refused = yield* Effect.exit(Effect.timeoutOption(firstFrame(enrollment.url), '5 seconds'))
          assert.isTrue(Exit.isFailure(refused), 'the listener still answers after the last holder left')
        }),
      ),
    deadline,
  )

  it.live(
    'a reload that changes only a non-listener fleet setting keeps the url and the joined worker',
    () =>
      live(
        Effect.gen(function* () {
          // `testCommand` reads no listener setting, so the coordinator the worker joined is still the right one.
          const options = { listen: { host: '127.0.0.1', port: 0 }, leaseTtlMs: 10_000, heartbeatMs: 1_000 }
          const kernel = yield* makeKernel([hostedTestFleetPlugin(options)])
          const enrollment = yield* kernel.invoke(fleetEnroll, {})

          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-hosted-worker-' })
          const joined = yield* Deferred.make<void>()
          yield* Effect.forkScoped(
            Effect.scoped(
              runWorker({
                url: enrollment.url,
                token: enrollment.token,
                workerId: 'hosted-1',
                homeDirectory: home,
                onJoined: Deferred.succeed(joined, undefined),
              }),
            ),
          )
          yield* Deferred.await(joined)

          yield* kernel.reload([hostedTestFleetPlugin({ ...options, testCommand: ['node', '{file}'] })])

          assert.strictEqual(
            (yield* kernel.invoke(fleetEnroll, {})).url,
            enrollment.url,
            'a setting that names no listener moved the coordinator to another port, and the worker lost its url',
          )
          assert.deepStrictEqual(
            (yield* kernel.invoke(fleetWorkers, {})).map(worker => worker.id),
            ['hosted-1'],
            'the reloaded plugin value sees no worker: it built a second coordinator',
          )
        }),
      ),
    deadline,
  )
})
