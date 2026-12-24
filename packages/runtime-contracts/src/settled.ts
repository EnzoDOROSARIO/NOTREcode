import { Clock, Duration, Effect, Option, Queue, Stream } from 'effect'

/**
 * One signal per burst of changes: the latest one, once none came for `quiet`, and at the latest `atMost` after the
 * burst's first. `Stream.debounce` has no such limit: while twenty turns each change something every few milliseconds
 * it never emits. Changes that arrive while the reader is busy fold into its next signal. A stream that ends or fails
 * inside a burst emits that burst's signal first.
 */
export const settled =
  (wait: { readonly quiet: Duration.Input; readonly atMost: Duration.Input }) =>
  <A, E, R>(changes: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const quiet = Duration.toMillis(wait.quiet)
        const atMost = Duration.toMillis(wait.atMost)
        const queue = yield* Stream.toQueue(changes, { capacity: 1, strategy: 'sliding' })
        const burst = Effect.gen(function* () {
          let latest = yield* Queue.take(queue)
          const last = (yield* Clock.currentTimeMillis) + atMost
          for (let left = atMost; left > 0; left = last - (yield* Clock.currentTimeMillis)) {
            const next = yield* Queue.take(queue).pipe(
              Effect.timeoutOption(Math.min(quiet, left)),
              // The queue keeps its end or failure: the next burst's first take reports it.
              Effect.catch(() => Effect.succeedNone),
            )
            if (Option.isNone(next)) break
            latest = next.value
          }

          return latest
        })

        return Stream.fromEffectRepeat(burst)
      }),
    )
