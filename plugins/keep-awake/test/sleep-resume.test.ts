import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer, Option, Ref, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { SleepInhibitor, type SleepInhibitorShape } from '../src/inhibitor.ts'
import { keepAwakePlugin } from '../src/plugin.ts'
import { SleepResume, type SleepSample } from '../src/sleep-resume.ts'

const seconds = (value: number) => value * 1_000

describe('the sleep gap detector', () => {
  it('reads a gap as sleep only when wall time outran the monotonic clock past the threshold', () => {
    const sample = (wallMs: number, monotonicMs: number): SleepSample => ({ wallMs, monotonicMs })
    // An ordinary interval: both clocks moved 30 s.
    assert.isUndefined(SleepResume.gapMs({ previous: sample(1_000, 1_000), current: sample(seconds(31), seconds(31)), thresholdMs: seconds(60) }))
    // Five minutes asleep: wall time jumped 300 s, monotonic time moved 10 s.
    assert.strictEqual(
      SleepResume.gapMs({ previous: sample(1_000, 1_000), current: sample(seconds(301), seconds(11)), thresholdMs: seconds(60) }),
      seconds(290),
    )
    // A gap under the threshold is an ordinary interval.
    assert.isUndefined(SleepResume.gapMs({ previous: sample(0, 0), current: sample(seconds(59), 0), thresholdMs: seconds(60) }))
    // The wall clock corrected backwards: not a sleep.
    assert.isUndefined(SleepResume.gapMs({ previous: sample(seconds(100), 0), current: sample(seconds(40), seconds(10)), thresholdMs: seconds(60) }))
  })

  it('names the minutes a thread reads, rounding to ≥ 1', () => {
    assert.strictEqual(
      SleepResume.text({ sleptMs: seconds(300) }),
      'The host resumed after sleeping 5 minutes: work that was in flight may have missed timers or leases while it slept.',
    )
    assert.strictEqual(
      SleepResume.text({ sleptMs: seconds(70) }),
      'The host resumed after sleeping 1 minute: work that was in flight may have missed timers or leases while it slept.',
    )
  })

  it('offers only the newest resumption, and only inside its notice window', () => {
    const earlier = { resumedAt: seconds(100), sleptMs: seconds(300) }
    const latest = { resumedAt: seconds(900), sleptMs: seconds(600) }
    const entries = SleepResume.entries({ resumptions: [earlier, latest], now: seconds(950), noticeMs: seconds(600) })
    assert.lengthOf(entries, 1)
    assert.deepStrictEqual(entries[0], {
      kind: 'host-resumed',
      key: `sleep-${seconds(900)}`,
      text: SleepResume.text({ sleptMs: seconds(600) }),
      source: 'keep-awake/sleep',
    })
    assert.deepStrictEqual(SleepResume.entries({ resumptions: [latest], now: seconds(900) + seconds(601), noticeMs: seconds(600) }), [], 'expired')
    assert.deepStrictEqual(SleepResume.entries({ resumptions: [latest], now: seconds(899), noticeMs: seconds(600) }), [], 'not yet')
    assert.deepStrictEqual(SleepResume.entries({ resumptions: [], now: seconds(900), noticeMs: seconds(600) }), [])
  })
})

/** `agent.context.inject`'s operation, as keep-awake selects it by id: the stand-in answers the empty snapshot. */
const injectSeam = defineOperation({
  id: 'agent.context.inject',
  kind: 'query',
  description: 'Stand-in for the agent loop context snapshot the sleep watch contributes to.',
  input: Schema.Struct({ threadId: Schema.String, agent: Schema.String, step: Schema.Int }),
  output: Schema.Array(Schema.Struct({ kind: Schema.String, key: Schema.String, text: Schema.String, source: Schema.String })),
})

const injectStub = definePlugin({
  id: 'sleep-resume-inject-stub',
  version: '1.0.0',
  operations: [injectSeam],
  setup: Effect.succeed([contribute(injectSeam).impl({ name: 'empty', run: () => Effect.succeed([]) })]),
})

const inertInhibitor: SleepInhibitorShape = {
  kind: 'caffeinate',
  unavailable: Effect.succeed(Option.none()),
  hold: () => Effect.succeed({ release: Effect.void }),
}

describe('the keep-awake sleep watch', () => {
  it.effect('a wall-clock jump reaches a running step as one host-resumed entry, and expires after its notice window', () =>
    Effect.gen(function* () {
      const reading = yield* Ref.make<SleepSample>({ wallMs: 0, monotonicMs: 0 })
      const kernel = yield* makeKernel(
        [
          injectStub,
          keepAwakePlugin({
            sleepWatch: {
              intervalMs: seconds(10),
              thresholdMs: seconds(60),
              noticeMs: seconds(120),
              sample: Ref.get(reading),
            },
          }),
        ],
        {},
      ).pipe(Effect.provide(Layer.succeed(SleepInhibitor, inertInhibitor)))
      const step = { threadId: 't1', agent: 'default', step: 1 }
      assert.deepStrictEqual(yield* kernel.invoke(injectSeam, step), [], 'no resumption before any sample')

      // An ordinary interval: both clocks moved 10 s, nothing is reported.
      yield* Ref.set(reading, { wallMs: seconds(10), monotonicMs: seconds(10) })
      yield* TestClock.adjust('10 seconds')
      assert.deepStrictEqual(yield* kernel.invoke(injectSeam, step), [])

      // The host slept about 5 minutes: wall time jumped 300 s while monotonic time moved 10 s.
      yield* Ref.set(reading, { wallMs: seconds(310), monotonicMs: seconds(20) })
      yield* TestClock.adjust('10 seconds')
      yield* TestClock.setTime(seconds(310))
      const entries = yield* kernel.invoke(injectSeam, step)
      assert.deepStrictEqual(entries, [
        {
          kind: 'host-resumed',
          key: `sleep-${seconds(310)}`,
          text: 'The host resumed after sleeping 5 minutes: work that was in flight may have missed timers or leases while it slept.',
          source: 'keep-awake/sleep',
        },
      ])

      // Past the notice window the reminder is no longer offered.
      yield* TestClock.setTime(seconds(310) + seconds(121))
      assert.deepStrictEqual(yield* kernel.invoke(injectSeam, step), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('off reports nothing, even after a gap', () =>
    Effect.gen(function* () {
      const reading = yield* Ref.make<SleepSample>({ wallMs: 0, monotonicMs: 0 })
      const kernel = yield* makeKernel([injectStub, keepAwakePlugin({ sleepWatch: { enabled: false, sample: Ref.get(reading) } })], {}).pipe(
        Effect.provide(Layer.succeed(SleepInhibitor, inertInhibitor)),
      )
      yield* Ref.set(reading, { wallMs: seconds(600), monotonicMs: seconds(1) })
      yield* TestClock.adjust('30 seconds')
      assert.deepStrictEqual(yield* kernel.invoke(injectSeam, { threadId: 't1', agent: 'default', step: 1 }), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
