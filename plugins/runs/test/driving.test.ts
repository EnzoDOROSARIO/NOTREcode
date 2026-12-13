import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber } from 'effect'
import { runsDriving, runsStart } from '../src/index.ts'
import { fixtureAppend, platform, restart, scratch } from './fixtures.ts'

const lines = (file: string, ...values: ReadonlyArray<string>) => ({ kind: 'fixture.lines', input: { path: file, lines: values }, runId: 'run-1' })

/** Holds the append of `line` open until released: a run its runtime is driving, with a live lease. */
const gate = (line: string) =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const plugin = definePlugin({
      id: 'gate',
      version: '1.0.0',
      setup: Effect.succeed([
        contribute(fixtureAppend).around({
          name: 'gate',
          band: 'outermost',
          wrap: next => input =>
            input.line === line ? Effect.andThen(Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)), next(input)) : next(input),
        }),
      ]),
    })
    return { plugin, reached: Deferred.await(reached), release: Deferred.succeed(release, undefined) }
  })

describe('runs.driving: the runs this runtime holds a live lease on', () => {
  it.live('lists a run blocked inside its step, and nothing once it settles', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const held = yield* gate('B')
      yield* restart({
        db,
        plugins: [held.plugin],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, lines(file, 'A', 'B')))
            yield* held.reached
            assert.deepStrictEqual(yield* session.kernel.invoke(runsDriving, {}), { runIds: ['run-1'] })
            yield* held.release
            const settled = yield* Fiber.join(started)
            assert.strictEqual(settled.state, 'completed')
            assert.deepStrictEqual(yield* session.kernel.invoke(runsDriving, {}), { runIds: [] })
          }),
      })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
