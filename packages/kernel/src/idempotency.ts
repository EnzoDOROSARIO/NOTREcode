import { Clock, Deferred, Effect, Exit } from 'effect'

/** How long a repeat still returns the first result: a double click, a retry after a lost answer. */
const windowMillis = 10 * 60_000
const capacity = 4_096

interface Entry {
  readonly at: number
  readonly done: Deferred.Deferred<unknown, unknown>
}

/**
 * Runs each (caller, operation, key) once while its result is kept: a repeat that arrives during the first call waits
 * for it, one that arrives after returns its result. A failure is forgotten, so a retry runs again. In memory and
 * bounded: a restart forgets, which a repeat seconds apart never meets.
 */
export const makeIdempotency = () => {
  const entries = new Map<string, Entry>()
  const prune = (now: number) => {
    for (const [key, entry] of entries) if (now - entry.at >= windowMillis || entries.size > capacity) entries.delete(key)
  }
  const once = <A, E, R>(key: string, run: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      prune(now)
      const existing = entries.get(key)
      if (existing !== undefined) {
        // SAFETY: the key holds the operation id, so the call that settled it was this same operation, with this result type.
        const first = Deferred.await(existing.done) as Effect.Effect<A, E>
        return yield* first
      }
      const done = Deferred.makeUnsafe<unknown, unknown>()
      entries.set(key, { at: now, done })
      // An interrupted or failed first call is forgotten, and whoever waited on it gets the same end.
      return yield* run.pipe(
        Effect.onExit(exit =>
          Effect.andThen(
            Effect.sync(() => {
              if (Exit.isFailure(exit)) entries.delete(key)
            }),
            Deferred.done(done, exit),
          ),
        ),
      )
    })
  return { once }
}
