import { Effect } from 'effect'
import { wasCutOff } from './cut-off.ts'

/** The pause before each further try: five of them, about 8 s in all, so a part that never loads is not asked for ever. */
const pauses = [250, 500, 1_000, 2_000, 4_000]

const waiting = new Set<() => void>()

/** Ends every pause: the connection is back, or the person pressed Retry. Each load starts its tries over. */
export const triesNow = (): void => {
  // Taken out first: a wake lets a load go on, which may wait again.
  const paused = [...waiting]
  waiting.clear()
  for (const wake of paused) wake()
}

/** Waits `millis`, or less when `triesNow` ends it; answers whether it did. */
const pause = (millis: number): Effect.Effect<boolean> =>
  Effect.raceFirst(
    Effect.as(Effect.sleep(millis), false),
    Effect.callback<boolean>(resume => {
      const wake = () => {
        waiting.delete(wake)
        resume(Effect.succeed(true))
      }
      waiting.add(wake)
      return Effect.sync(() => waiting.delete(wake))
    }),
  )

const triesFrom = <A>(load: () => Promise<A>, tried: number): Effect.Effect<A, unknown> =>
  Effect.tryPromise(load).pipe(
    Effect.catch(({ cause }) => {
      const millis = pauses[tried]
      if (millis === undefined || !wasCutOff(cause)) return Effect.fail(cause)

      return Effect.flatMap(pause(millis), woken => triesFrom(load, woken ? 0 : tried + 1))
    }),
  )

/** Tells the page that code did not arrive: `theme-boot.js` counts it and says it to the server, whose log keeps it. */
const sayMissed = (): void => {
  if ('dispatchEvent' in globalThis) globalThis.dispatchEvent(new Event('notrecode:code-missed'))
}

/**
 * A dynamic `import()` tried again while it is cut off (the server restarts, the network drops), a fixed number of times
 * with a growing pause. Fails with what the last try was rejected with. A load that was cut off counts once, however many
 * tries it takes.
 */
export const chunkTries = <A>(load: () => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.suspend(() => {
    let said = false
    return triesFrom(
      () =>
        load().catch((cause: unknown) => {
          if (!said && wasCutOff(cause)) {
            said = true
            sayMissed()
          }
          throw cause
        }),
      0,
    )
  })
