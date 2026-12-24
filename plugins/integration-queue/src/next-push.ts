import { Clock, Deferred, Duration, Effect, Option, Ref } from 'effect'

/** How a lane's wait for the other lane's push ended. */
interface Waited {
  /** The lane it let go first. */
  readonly lane: number
  readonly seconds: number
  /** The limit ended the wait: that lane neither pushed nor was refused in time, and its claim is gone. */
  readonly over: boolean
}

/**
 * Which lane pushes next. A line gates longer than its neighbours when it changes more, so a lane of short lines could
 * move main under it at every try (2026-12-24: 3294 was green twice and lost its push twice). A lane that lost its push
 * and gates its line again claims the next one; the other lane keeps gating and holds its own push until that line was
 * pushed or refused, for `limitSeconds` at most, so a gate that hangs never stops the other lane.
 *
 * Held in memory: both lanes are fibers of one consumer. A consumer that hands over while a lane gates drops the claim, as
 * a crash does: both lanes can push, and the line that waited longest may gate once more.
 */
export const makeNextPush = Effect.fnUntraced(function* (input: { readonly limitSeconds?: number } = {}) {
  const claim = yield* Ref.make(Option.none<{ readonly lane: number; readonly done: Deferred.Deferred<void> }>())
  const otherThan = (lane: number) => Effect.map(Ref.get(claim), held => Option.filter(held, one => one.lane !== lane))

  /** The lane that lost its push claims the next one; one claim at a time, the first keeps it. */
  const take = Effect.fnUntraced(function* (lane: number) {
    const done = yield* Deferred.make<void>()
    yield* Ref.update(claim, held => (Option.isSome(held) ? held : Option.some({ lane, done })))
  })

  /** Ends the claim of `lane`, if it holds one: the lane that waits goes on. */
  const free = Effect.fnUntraced(function* (lane: number) {
    const held = yield* Ref.modify(claim, now => (Option.exists(now, one => one.lane === lane) ? [now, Option.none()] : [Option.none(), now]))
    if (Option.isSome(held)) yield* Deferred.succeed(held.value.done, undefined)
  })

  /** Waits until no other lane has the next push; none when it had not to wait. */
  const wait = Effect.fn('landing next push wait')(function* (lane: number) {
    const held = yield* otherThan(lane)
    if (Option.isNone(held)) return Option.none<Waited>()
    const started = yield* Clock.currentTimeMillis
    const ended = yield* Deferred.await(held.value.done).pipe(Effect.timeoutOption(Duration.seconds(input.limitSeconds ?? 900)))
    if (Option.isNone(ended)) yield* free(held.value.lane)
    const seconds = Math.round(((yield* Clock.currentTimeMillis) - started) / 1000)

    return Option.some<Waited>({ lane: held.value.lane, seconds, over: Option.isNone(ended) })
  })

  return { take, free, wait, heldByOther: (lane: number) => Effect.map(otherThan(lane), Option.isSome) }
})

export type NextPush = Effect.Success<ReturnType<typeof makeNextPush>>
