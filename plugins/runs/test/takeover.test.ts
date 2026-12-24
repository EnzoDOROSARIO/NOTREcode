import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Deferred, Effect, Fiber, Layer, Option, Schema } from 'effect'
import { activity, runKind, RunScope } from '../src/authoring.ts'
import { runsCancel, runsGet, runsPlugin, runsRecover, runsStart } from '../src/index.ts'
import { clockAhead, platform, scratch } from './fixtures.ts'

const Empty = Schema.Struct({})

/**
 * One process on the journal. With `hangs`, its body never ends by itself, and when it is cut it reports what
 * `takenOver` said: what a CLI turn asks before it stops its CLI.
 */
const processOn = (db: string, options: { readonly hangs: boolean }) =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>()
    const cut = yield* Deferred.make<boolean>()
    const hold = Effect.gen(function* () {
      const scope = yield* RunScope
      yield* Deferred.succeed(reached, undefined)
      yield* Effect.never.pipe(Effect.onInterrupt(() => Effect.flatMap(scope.takenOver, taken => Deferred.succeed(cut, taken))))
    })
    const plugin = definePlugin({
      id: 'fixture-held',
      version: '1.0.0',
      setup: Effect.succeed(
        runKind({
          kind: 'fixture.held',
          description: 'Runs one activity, which holds in the process under test.',
          input: Empty,
          output: Empty,
          run: () => activity('hold', () => (options.hangs ? Effect.as(hold, {}) : Effect.succeed({})), { output: Empty }),
        }),
      ),
    })
    const services = yield* Layer.build(SqlitePlatform.node({ filename: db }))
    const kernel = yield* makeKernel([runsPlugin({ heartbeat: 50 }), plugin]).pipe(Effect.provideContext(services))

    return { kernel, reached: Deferred.await(reached), cut: Deferred.await(cut) }
  })

/**
 * Incident 2026-12-23: a loaded server missed its lease, the other server on the same home took its turns, and the first
 * one went on driving them. Each kept its connection to the turn's CLI session, so the session never counted as idle.
 */
describe('a drive whose run another process took', () => {
  it.live('ends at its next heartbeat and tells its body that the run goes on elsewhere', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const first = yield* processOn(db, { hangs: true })
      const driving = yield* Effect.forkChild(first.kernel.invoke(runsStart, { kind: 'fixture.held', input: {}, runId: 'taken' }))
      yield* first.reached

      const second = yield* processOn(db, { hangs: false })
      const recovered = yield* second.kernel.invoke(runsRecover, {}).pipe(Effect.provideService(Clock.Clock, yield* clockAhead(60_000)))
      assert.deepStrictEqual(
        recovered.resumed.map(run => [run.runId, run.state]),
        [['taken', 'completed']],
      )

      const ended = yield* Fiber.join(driving).pipe(Effect.timeoutOption('5 seconds'))
      assert.isTrue(Option.isSome(ended), 'the superseded drive went on after another process took its run')
      assert.isTrue(yield* first.cut)
      assert.strictEqual((yield* first.kernel.invoke(runsGet, { runId: 'taken' })).state, 'completed', 'the old drive left the settled run alone')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('ends when another process force-stops the run, and nobody continues it', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const first = yield* processOn(db, { hangs: true })
      const driving = yield* Effect.forkChild(first.kernel.invoke(runsStart, { kind: 'fixture.held', input: {}, runId: 'stopped' }))
      yield* first.reached

      const second = yield* processOn(db, { hangs: false })
      const forced = yield* second.kernel.invoke(runsCancel, { runId: 'stopped', force: true }).pipe(withInvocation(human('alice')))
      assert.strictEqual(forced.run.state, 'cancelled')

      const ended = yield* Fiber.join(driving).pipe(Effect.timeoutOption('5 seconds'))
      assert.isTrue(Option.isSome(ended), 'the superseded drive went on after another process stopped its run')
      assert.isFalse(yield* first.cut, 'a stopped run is not taken over: its body stops what it started')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
