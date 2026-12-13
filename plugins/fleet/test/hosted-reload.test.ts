import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Deferred, Effect, Exit, FileSystem } from 'effect'
import { Socket } from 'effect/socket'
import { fleetEnroll, fleetRun, fleetWorkers } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'
import { hostedTestFleetPlugin } from '../src/testing.ts'

/** One worker joins over loopback and one command crosses a reload: the budget only bounds a hung run. */
const deadline = 30_000

/** A connect attempt on a listener nobody serves: the handshake is refused, and a listener that answers never sends a frame unprompted. */
const firstFrame = (url: string) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(url)
    const pull = yield* Socket.readerString(socket)
    return yield* pull
  }).pipe(Effect.scoped)

describe('a hosted coordinator across kernel generations', () => {
  it.live(
    'a reload with the same hosted plugin keeps the listener, the port and the joined worker',
    () =>
      live(
        Effect.gen(function* () {
          // One plugin value, reloaded as is: what a config change does when `fleet` settings did not change.
          const plugin = hostedTestFleetPlugin({ listen: { port: 0 }, leaseTtlMs: 10_000, heartbeatMs: 1_000 })
          const kernel = yield* makeKernel([plugin])
          const enrollment = yield* kernel.invoke(fleetEnroll, {})

          const fs = yield* FileSystem.FileSystem
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-reload-worker-' })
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

          yield* kernel.reload([plugin])

          assert.strictEqual((yield* kernel.invoke(fleetEnroll, {})).url, enrollment.url, 'the reloaded generation serves another port')
          assert.deepStrictEqual(
            (yield* kernel.invoke(fleetWorkers, {})).map(worker => worker.id),
            ['hosted-1'],
            'the reloaded generation sees no worker: the join it should have kept lives in the retired coordinator',
          )
          const ran = yield* kernel.invoke(fleetRun, { command: 'echo ok', placement: 'remote' })
          assert.strictEqual(ran.result.ranOn, 'hosted-1')
          assert.strictEqual(ran.result.stdout.trim(), 'ok')
          assert.strictEqual(joins.count, 1, 'the worker rejoined: the reload dropped its connection instead of keeping it')
        }),
      ),
    deadline,
  )

  it.live(
    'a reload that drops the plugin closes the listener',
    () =>
      live(
        Effect.gen(function* () {
          const plugin = hostedTestFleetPlugin({ listen: { port: 0 } })
          const kernel = yield* makeKernel([plugin])
          const { url } = yield* kernel.invoke(fleetEnroll, {})
          yield* kernel.reload([])
          const refused = yield* Effect.exit(Effect.timeoutOption(firstFrame(url), '5 seconds'))
          assert.isTrue(
            Exit.isFailure(refused),
            'the listener still answers after the plugin left: the last generation to hold the coordinator never closed it',
          )
        }),
      ),
    deadline,
  )
})
