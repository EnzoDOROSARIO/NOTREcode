import { Clock, Deferred, Duration, Effect, Random, Ref, Schema } from 'effect'

/**
 * Deterministic time and ids for a replay. Wall time and monotonic time come from the scheduler, not the machine, and
 * ids come from a seeded Random, so two replays of one archive read the same clock and mint the same ids in the same
 * order (plan 3.1.3). The clock only moves when the player advances it to a record's offset.
 */

export const nanosPerMillis = 1_000_000n

/** A record asked for time before the offset the clock already reached: the archive's order is not the capture's. */
class ReplayOutOfOrder extends Schema.TaggedError<ReplayOutOfOrder>()('ReplayOutOfOrder', {
  currentNanos: Schema.Int,
  requestedNanos: Schema.Int,
  hint: Schema.String,
}) {}

export interface VirtualClock {
  /** The current virtual offset from the manifest's origin, in nanoseconds. */
  readonly nowNanos: Effect.Effect<bigint>
  /** Moves the clock to `offsetNanos`; the same offset again is a tie, kept in seq order. */
  readonly advanceTo: (offsetNanos: number) => Effect.Effect<void, ReplayOutOfOrder>
  /** What to provide: `Clock`'s readings, and a `sleep` that waits for the scheduler instead of a timer. */
  readonly clock: Clock.Clock
  /**
   * The scheduler's promise that the clock will reach `targetNanos`. A virtual `sleep` waits on it, so a program that
   * sleeps is driven by the archive's next record and never by real time. A target nobody advances to fails its sleep
   * rather than hanging (rule 10: doubt is a blocker, not a hang).
   */
  readonly expect: (targetNanos: number) => Effect.Effect<void, ReplayOutOfOrder>
}

const clockOf = (options: {
  readonly wallOriginMillis: number
  readonly monotonicOriginNanos: bigint
  readonly now: Ref.Ref<bigint>
  readonly sleep: Clock.Clock['sleep']
}): Clock.Clock => {
  const offset = () => Ref.getUnsafe(options.now)
  return {
    currentTimeMillisUnsafe: () => options.wallOriginMillis + Number(offset() / nanosPerMillis),
    currentTimeMillis: Effect.sync(() => options.wallOriginMillis + Number(offset() / nanosPerMillis)),
    currentTimeNanosUnsafe: () => BigInt(options.wallOriginMillis) * nanosPerMillis + offset(),
    currentTimeNanos: Effect.sync(() => BigInt(options.wallOriginMillis) * nanosPerMillis + offset()),
    monotonicTimeNanosUnsafe: () => options.monotonicOriginNanos + offset(),
    monotonicTimeNanos: Effect.sync(() => options.monotonicOriginNanos + offset()),
    sleep: options.sleep,
  }
}

export interface VirtualClockOptions {
  readonly wallOriginMillis: number
  readonly monotonicOriginNanos: number
}

interface Waiter {
  readonly target: bigint
  readonly resume: Deferred.Deferred<void>
}

/**
 * A clock that only moves when the player advances it. `advanceTo` keeps the archive's order (a backward offset fails
 * with `ReplayOutOfOrder`) and resolves every sleep whose target it reached, so a sleeping program is driven by the
 * archive's next boundary and never by a real timer.
 */
const makeVirtualClock = (options: VirtualClockOptions): Effect.Effect<VirtualClock> =>
  Effect.gen(function* () {
    const now = yield* Ref.make(0n)
    const waiting = yield* Ref.make<ReadonlyArray<Waiter>>([])
    const outOfOrder = (current: bigint, requested: number) =>
      new ReplayOutOfOrder({
        currentNanos: Number(current),
        requestedNanos: requested,
        hint: 'This archive moves its virtual clock backwards, which a replay never does: re-export it, or report the exporter.',
      })
    const advanceTo = (offsetNanos: number) =>
      Effect.gen(function* () {
        const requested = BigInt(offsetNanos)
        const current = yield* Ref.get(now)
        if (requested < current) return yield* outOfOrder(current, offsetNanos)
        yield* Ref.set(now, requested)
        const pending = yield* Ref.get(waiting)
        yield* Ref.set(
          waiting,
          pending.filter(entry => entry.target > requested),
        )
        yield* Effect.forEach(
          pending.filter(entry => entry.target <= requested),
          entry => Deferred.succeed(entry.resume, undefined),
          { discard: true },
        )
      })
    const expect = (targetNanos: number) =>
      Effect.gen(function* () {
        const target = BigInt(targetNanos)
        const current = yield* Ref.get(now)
        if (target < current) return yield* outOfOrder(current, targetNanos)
        const resume = yield* Deferred.make<void>()
        yield* Ref.update(waiting, entries => [...entries, { target, resume }])
      })
    // Effect's `Clock.sleep` takes a Duration: the wait is registered at the offset it implies, and `advanceTo` resumes it.
    const sleep = (duration: Duration.Duration) =>
      Effect.gen(function* () {
        const current = yield* Ref.get(now)
        const resume = yield* Deferred.make<void>()
        yield* Ref.update(waiting, entries => [...entries, { target: current + BigInt(Duration.toMillis(duration)) * nanosPerMillis, resume }])
        yield* Deferred.await(resume)
      })
    return {
      nowNanos: Ref.get(now),
      advanceTo,
      expect,
      clock: clockOf({ wallOriginMillis: options.wallOriginMillis, monotonicOriginNanos: BigInt(options.monotonicOriginNanos), now, sleep }),
    }
  })

/** A program run with the virtual clock and a seeded Random: the two things a replay must not take from the machine. */
const withVirtualTimeOf = <A, E, R>(options: {
  readonly clock: VirtualClock
  readonly seed: number
  readonly effect: Effect.Effect<A, E, R>
}): Effect.Effect<A, E, R> => options.effect.pipe(Effect.provideService(Clock.Clock, options.clock.clock), Random.withSeed(String(options.seed)))

/** The seeded id source: a replay mints `prefix:0`, `prefix:1`, ... the same way twice, never from the clock. */
const seededIdsOf = (options: { readonly prefix: string }): Effect.Effect<Effect.Effect<string>> =>
  Effect.gen(function* () {
    const counter = yield* Ref.make(0)
    return Effect.map(
      Ref.getAndUpdate(counter, current => current + 1),
      index => `${options.prefix}:${index}`,
    )
  })

/** The deterministic substitutes a replay provides: a clock the player moves, and ids a seed repeats. */
export const VirtualTime = { clock: makeVirtualClock, with: withVirtualTimeOf, ids: seededIdsOf }
