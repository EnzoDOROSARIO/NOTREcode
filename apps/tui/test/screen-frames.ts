import { Effect, Ref } from 'effect'
import type { Seen } from './harness.ts'

/** Just what a wait needs: the newest frame the TUI drew. */
interface Frames {
  readonly latest: Effect.Effect<Seen | null>
}

const attempts = 400
const interval = '25 millis'

/**
 * Waits for a frame matching `predicate` by reading the newest one, and dies with the last frame drawn after ten seconds.
 * `frames.until` subscribes to the frame ref instead, and a subscription that cannot be interrupted never times out: a
 * failing wait then hangs until the test's own timeout, without the frame that would explain it.
 */
export const frameMatching = (frames: Frames, predicate: (seen: Seen) => boolean, what: string): Effect.Effect<Seen> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const seen = yield* frames.latest
      if (seen !== null && predicate(seen)) return seen
      yield* Effect.sleep(interval)
    }
    const seen = yield* frames.latest
    return yield* Effect.die(new Error(`no frame showing ${what} after ${(attempts * 25) / 1000} s; last frame:\n${seen?.text ?? '(none)'}`))
  })

/**
 * Waits until the operations the TUI really called number at least `count`, and dies naming the last one it saw: an action
 * whose reload draws the same frame (a list that did not change) still proves its kernel call this way.
 */
export const callsUntil = <A>(calls: Ref.Ref<ReadonlyArray<A>>, count: number, what: string): Effect.Effect<ReadonlyArray<A>> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt++) {
      const all = yield* Ref.get(calls)
      if (all.length >= count) return all
      yield* Effect.sleep(interval)
    }
    const all = yield* Ref.get(calls)
    return yield* Effect.die(new Error(`no ${what} after ${(attempts * 25) / 1000} s; the calls were:\n${all.map(call => JSON.stringify(call)).join('\n')}`))
  })
