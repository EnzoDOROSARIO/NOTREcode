import { Effect, Exit } from 'effect'

interface Turn {
  start: () => void
  granted: boolean
}

/**
 * Lets `places` reads run at once; the others wait, and the threads they wait for are served in turn. A thread that was
 * served goes behind every thread that waits now, so neither a burst on one thread nor a caller that walks over many
 * threads keeps the others waiting.
 *
 * Not Effect's `PartitionedSemaphore`: that one (4.2) goes over its keys in the order they came, new ones included, before
 * it returns to a key it served. A walk over ever new threads kept the second read of an open page waiting until the walk
 * was over (20 s on the live server, 2026-12-25).
 */
const make = (options: { readonly places: number }) => {
  let free = options.places
  const waiting = new Map<string, Set<Turn>>()

  /** Hands the place of a read that ended to the thread first in line. */
  const leave = Effect.sync(() => {
    const [next] = waiting
    const [turn] = next?.[1] ?? []
    if (next === undefined || turn === undefined) {
      free += 1
      return
    }
    const [thread, turns] = next
    turns.delete(turn)
    waiting.delete(thread)
    if (turns.size > 0) waiting.set(thread, turns)
    turn.granted = true
    turn.start()
  })

  const wait = (thread: string, turn: Turn) =>
    Effect.callback<void>(resume => {
      turn.start = () => resume(Effect.void)
      const turns = waiting.get(thread) ?? new Set<Turn>()
      waiting.set(thread, turns.add(turn))

      return Effect.sync(() => {
        if (turns.delete(turn) && turns.size === 0) waiting.delete(thread)
      })
    })

  return {
    /** Runs a read of `thread` once it has a place. */
    read:
      (thread: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.uninterruptibleMask(restore =>
          Effect.suspend(() => {
            const run = Effect.ensuring(restore(effect), leave)
            if (free > 0) {
              free -= 1
              return run
            }
            const turn: Turn = { start: () => undefined, granted: false }
            // A read stopped in the moment it gets its place gives the place on.
            const entered = Effect.onExit(restore(wait(thread, turn)), exit => (Exit.isFailure(exit) && turn.granted ? leave : Effect.void))

            return Effect.andThen(entered, run)
          }),
        ),
  }
}

export const PageTurns = { make }
