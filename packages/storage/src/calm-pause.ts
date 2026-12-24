import { Clock, Effect } from 'effect'

/** A pause that ends this much late found the server busy: the work waits again, longer each time, a few times at most. */
const busyMillis = 20
const longestWait = 2000
const busyWaits = 5

/**
 * The pause between two steps of background work on the one database connection: `millis`, and again while it ends late.
 * Other work held the server meanwhile, and goes first.
 */
export const calmPause = Effect.fnUntraced(function* (millis: number) {
  let next = millis
  for (let waits = 0; waits < busyWaits; waits += 1) {
    const from = yield* Clock.currentTimeMillis
    yield* Effect.sleep(next)
    if ((yield* Clock.currentTimeMillis) - from - next <= busyMillis) return
    next = Math.min(next * 2, longestWait)
  }
})
