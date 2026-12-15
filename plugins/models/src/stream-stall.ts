import { Duration, Effect, Stream } from 'effect'

/** Default stall bounds (ms), the values opencode uses for DeepSeek: 10 min before a first byte, 15 min between parts. */
export const streamTimeoutDefaults = { firstByteMillis: 600_000, idleMillis: 900_000 } as const

export interface StallBounds {
  readonly firstByteMillis: number
  readonly idleMillis: number
}

export type StallPhase = 'first-byte' | 'idle'

/**
 * Bounds each pull of a stream: `firstByteMillis` on the first pull, `idleMillis` on every later one. A bound of `0`
 * leaves that pull untouched. When a bound wins, the pull is interrupted and `onStall` fails the stream instead.
 */
export const boundStalls =
  <A, E, R, E2, R2>(options: StallBounds & { readonly onStall: (phase: StallPhase) => Effect.Effect<never, E2, R2> }) =>
  (stream: Stream.Stream<A, E, R>): Stream.Stream<A, E | E2, R | R2> =>
    Stream.transformPull(stream, pull => {
      let first = true
      return Effect.succeed(
        Effect.suspend(() => {
          const phase: StallPhase = first ? 'first-byte' : 'idle'
          const millis = first ? options.firstByteMillis : options.idleMillis
          const next = pull.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                first = false
              }),
            ),
          )
          return millis === 0
            ? next
            : Effect.timeoutOrElse(next, {
                duration: Duration.millis(millis),
                orElse: () => options.onStall(phase),
              })
        }),
      )
    })
