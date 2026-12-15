import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Fiber, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { runKind } from '../src/authoring.ts'
import { runsGet, runsStart } from '../src/index.ts'
import { bootKernel, platform, scratch } from './fixtures.ts'

/**
 * The stall watchdog: a running run nothing heard of for `stallAfterMillis` is failed as stalled and its exclusive slot is
 * freed, so the next pass of the same key starts instead of answering the stuck one forever.
 */

const Output = Schema.Struct({ ok: Schema.Boolean })
const heldKind = 'fixture.watchdog-held'
const quickKind = 'fixture.watchdog-quick'

const kinds = (reached: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-stall-watchdog',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: heldKind,
        description: 'Stays running without progress until the watchdog fails it.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.as(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never), { ok: true }),
      }),
      ...runKind({
        kind: quickKind,
        description: 'Finishes at once.',
        input: Schema.Struct({}),
        output: Output,
        startOperation: null,
        run: () => Effect.succeed({ ok: true }),
      }),
    ]),
  })

describe('runs stall watchdog', () => {
  it.effect('a running run with no progress past the threshold is failed as stalled and frees its exclusive slot', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const reached = yield* Deferred.make<void>()
        const kernel = yield* bootKernel({
          db: dirs.db,
          runs: { stallAfterMillis: 60_000, timerPollInterval: '1 second' },
          plugins: [kinds(reached)],
        })
        const stuck = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: heldKind, input: {}, runId: 'pass-1', exclusiveKey: 'sync:linear:ENG' }))
        yield* Deferred.await(reached)
        yield* TestClock.adjust('30 seconds')
        const before = yield* kernel.invoke(runsGet, { runId: 'pass-1' })
        assert.strictEqual(before.state, 'running', 'before the threshold the watchdog leaves the run alone')
        yield* TestClock.adjust('2 minutes')
        const stalled = yield* kernel.invoke(runsGet, { runId: 'pass-1' })
        assert.strictEqual(stalled.state, 'failed')
        assert.isTrue(stalled.reason?.startsWith('stalled:') === true, `reason was ${String(stalled.reason)}`)
        const next = yield* kernel.invoke(runsStart, { kind: quickKind, input: {}, runId: 'pass-2', exclusiveKey: 'sync:linear:ENG' })
        assert.strictEqual(next.runId, 'pass-2', 'the freed slot lets the next pass start')
        yield* Fiber.interrupt(stuck)
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.effect('without the option no watchdog runs: a quiet running run stays running', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const reached = yield* Deferred.make<void>()
        const kernel = yield* bootKernel({ db: dirs.db, plugins: [kinds(reached)] })
        const stuck = yield* Effect.forkChild(kernel.invoke(runsStart, { kind: heldKind, input: {}, runId: 'pass-1', exclusiveKey: 'sync:linear:ENG' }))
        yield* Deferred.await(reached)
        yield* TestClock.adjust('2 hours')
        const still = yield* kernel.invoke(runsGet, { runId: 'pass-1' })
        assert.strictEqual(still.state, 'running')
        yield* Fiber.interrupt(stuck)
      }),
    ).pipe(Effect.provide(platform)),
  )
})
