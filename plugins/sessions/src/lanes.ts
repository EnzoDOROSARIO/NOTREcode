import { Effect, Stream, SubscriptionRef } from 'effect'

/**
 * Two priority lanes over one index: an interactive query never waits for bulk indexing. Bulk work runs in small
 * batches and starts each batch only while no query is in flight, so a search during a long first index answers from
 * what is indexed so far instead of queueing behind it.
 */
export const makeLanes = Effect.gen(function* () {
  const queries = yield* SubscriptionRef.make(0)
  const bulk = yield* SubscriptionRef.make(0)
  const idle = SubscriptionRef.changes(queries).pipe(
    Stream.filter(count => count === 0),
    Stream.runHead,
    Effect.asVoid,
  )
  return {
    /** Runs a query in the interactive lane. */
    interactive: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        SubscriptionRef.update(queries, count => count + 1),
        () => effect,
        () => SubscriptionRef.update(queries, count => count - 1),
      ),
    /** Runs one bulk batch once no query is in flight. */
    batch: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.andThen(idle, effect),
    /** Marks a whole bulk run, so queries can report that the index is still filling. */
    bulk: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        SubscriptionRef.update(bulk, count => count + 1),
        () => effect,
        () => SubscriptionRef.update(bulk, count => count - 1),
      ),
    indexing: Effect.map(SubscriptionRef.get(bulk), count => count > 0),
  }
})

export type Lanes = Effect.Success<typeof makeLanes>
