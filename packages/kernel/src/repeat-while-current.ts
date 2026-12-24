import { type Duration, Effect } from 'effect'
import type { KernelHandleShape } from './kernel-service.ts'

/**
 * Repeats a setup's background work every `every` until a newer generation replaces the one that forked it, whose own
 * loop takes over. A pass that started always finishes: only the wait between two passes is cut short.
 */
export const repeatWhileCurrent =
  (handle: Pick<KernelHandleShape, 'retired'>, every: Duration.Input) =>
  <A, E, R>(pass: Effect.Effect<A, E, R>): Effect.Effect<void, E, R> =>
    pass.pipe(
      Effect.andThen(Effect.raceFirst(Effect.as(handle.retired, true), Effect.as(Effect.sleep(every), false))),
      Effect.repeat({ until: replaced => replaced }),
      Effect.asVoid,
    )
