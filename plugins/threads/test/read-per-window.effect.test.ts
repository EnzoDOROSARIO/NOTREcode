import { assert, describe, it } from '@effect/vitest'
import { type Duration, Effect, Fiber, Queue, Ref, Schedule, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { readPerWindow } from '../src/ui/read-per-window.ts'

/** Lets every fiber that can run do so, at the same clock time. */
const settled = Effect.repeat(Effect.yieldNow, { times: 50 })

/** Runs an effect that sleeps while the test's clock moves 10 s, in small steps so each new sleep is met. */
const whileTimePasses = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const running = yield* Effect.forkChild(effect)
    yield* Effect.repeat(settled.pipe(Effect.andThen(TestClock.adjust('500 millis'))), { times: 20 })

    return yield* Fiber.join(running)
  })

describe('the reads a busy source asks for', () => {
  /** Follows a source the test feeds, and tells how many reads it asked for so far. */
  const followingWith = (options: { readonly late: boolean }) =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<number>()
      const reads = yield* Ref.make(0)
      yield* Stream.fromQueue(changes).pipe(
        readPerWindow({ window: '2 seconds', ...options }),
        Stream.runForEach(() => Ref.update(reads, count => count + 1)),
        Effect.forkChild,
      )

      return {
        change: Queue.offer(changes, 1).pipe(Effect.andThen(settled)),
        pass: (time: Duration.Input) => settled.pipe(Effect.andThen(TestClock.adjust(time)), Effect.andThen(settled)),
        reads: Ref.get(reads),
      }
    })

  const following = followingWith({ late: false })

  it.effect('the first change is read at once, also after a quiet time', () =>
    Effect.gen(function* () {
      const source = yield* following
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 0, 'no change, no read')
      yield* source.change
      assert.strictEqual(yield* source.reads, 1)
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 1, 'one change asks for one read')
      yield* source.change
      assert.strictEqual(yield* source.reads, 2)
    }),
  )

  it.effect('a burst asks for one more read, when its window ends', () =>
    Effect.gen(function* () {
      const source = yield* following
      yield* Effect.repeat(source.change, { times: 9 })
      yield* source.pass('1999 millis')
      assert.strictEqual(yield* source.reads, 1)
      yield* source.pass('1 millis')
      assert.strictEqual(yield* source.reads, 2)
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 2)
    }),
  )

  it.effect('a source that never rests is read once per window, and its last change is read', () =>
    Effect.gen(function* () {
      const source = yield* following
      // A change every 500 ms from 0 to 9.5 s: reads at 0, 2, 4, 6 and 8 s, then one at 10 s for the last changes.
      yield* Effect.repeat(source.change.pipe(Effect.andThen(source.pass('500 millis'))), { times: 19 })
      assert.strictEqual(yield* source.reads, 6)
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 6)
    }),
  )

  it.effect('a change that comes in the last window is still read when the source ends', () =>
    Effect.gen(function* () {
      const reads = yield* Stream.make(1).pipe(
        Stream.concat(Stream.make(2).pipe(Stream.schedule(Schedule.spaced('1 second')))),
        readPerWindow({ window: '2 seconds' }),
        Stream.runCollect,
        whileTimePasses,
      )
      assert.strictEqual(reads.length, 2)
    }),
  )

  // An external agent's answer is posted before its usage is recorded: the thread meter's first read is too early.
  it.effect('a late read comes once more when the source rests, and not while it is busy', () =>
    Effect.gen(function* () {
      const source = yield* followingWith({ late: true })
      yield* source.change
      assert.strictEqual(yield* source.reads, 1)
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 2, 'the change, then once more')
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 2)
      yield* Effect.repeat(source.change.pipe(Effect.andThen(source.pass('500 millis'))), { times: 19 })
      assert.strictEqual(yield* source.reads, 8, 'once per window, as without it')
      yield* source.pass('10 seconds')
      assert.strictEqual(yield* source.reads, 9)
    }),
  )
})
