import { assert, describe, it } from '@effect/vitest'
import { makeKernel, type Plugin } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Deferred, Effect, Fiber, Layer } from 'effect'
import { crashPoints, linesPlugin, platform, scratch, type Services } from './fixtures.ts'
import { runsCancel, runsGet, runsList, runsPlugin, runsStart } from '../src/index.ts'

/** One process lifetime on the shared journal; its crash point pauses the run before line `B`. */
const lifetime = (options: { readonly db: string }) =>
  Effect.gen(function* () {
    const paused = yield* Deferred.make<void>()
    const crash = crashPoints({
      emit: event => (event.type === 'paused' ? Effect.asVoid(Deferred.succeed(paused, undefined)) : Effect.void),
      pauseBefore: 'B',
    })
    const context = yield* Layer.build(SqlitePlatform.node({ filename: options.db }))
    const plugins: ReadonlyArray<Plugin<Services>> = [runsPlugin(), linesPlugin(), crash]
    const kernel = yield* makeKernel(plugins).pipe(Effect.provideContext(context))
    return { kernel, paused: Deferred.await(paused) }
  })

/** The run's process ends at `B`: the drive is gone, the row still says `running`. */
const orphan = (db: string, file: string) =>
  Effect.gen(function* () {
    const first = yield* lifetime({ db })
    const fiber = yield* Effect.forkChild(first.kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines: ['A', 'B'] }, runId: 'run-1' }))
    yield* first.paused
    yield* Fiber.interrupt(fiber)
    assert.strictEqual((yield* first.kernel.invoke(runsGet, { runId: 'run-1' })).state, 'running')
  })

describe('a running run whose process ended', () => {
  it.live('runs.cancel settles it: the row is cancelled and runs.list stops reporting it as running', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      yield* orphan(db, file)
      // The server that is still up: it did not start the run and never drove it.
      const server = yield* lifetime({ db })
      yield* server.kernel.invoke(runsCancel, { runId: 'run-1' })
      assert.strictEqual((yield* server.kernel.invoke(runsGet, { runId: 'run-1' })).state, 'cancelled')
      const running = yield* server.kernel.invoke(runsList, { states: ['running'] })
      assert.deepStrictEqual(
        running.map(run => run.runId),
        [],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
