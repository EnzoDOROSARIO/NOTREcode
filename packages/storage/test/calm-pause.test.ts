import { assert, describe, it } from '@effect/vitest'
import { calmPause } from '@notrecode/storage/calm-pause'
import { Clock, Duration, Effect } from 'effect'

/** The pauses asked for, on a clock where the first `late` of them end 100 ms late. */
const pauses = (millis: number, late: number) =>
  Effect.gen(function* () {
    const asked: Array<number> = []
    let now = 0
    const clock: Clock.Clock = {
      currentTimeMillisUnsafe: () => now,
      currentTimeMillis: Effect.sync(() => now),
      currentTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
      monotonicTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
      monotonicTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
      sleep: duration =>
        Effect.sync(() => {
          asked.push(Duration.toMillis(duration))
          now += Duration.toMillis(duration) + (asked.length <= late ? 100 : 0)
        }),
    }
    yield* Effect.provideService(calmPause(millis), Clock.Clock, clock)

    return asked
  })

describe('calmPause', () => {
  it.effect('waits once on a calm server, and longer each time on a busy one, five times at most', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* pauses(100, 0), [100])
      assert.deepStrictEqual(yield* pauses(100, 2), [100, 200, 400])
      assert.deepStrictEqual(yield* pauses(800, 9), [800, 1600, 2000, 2000, 2000])
    }),
  )
})
