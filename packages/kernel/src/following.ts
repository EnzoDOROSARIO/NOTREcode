import { Context, Effect, Stream } from 'effect'

/**
 * Who a subscription tells, by operation id, that it hears every later change. A stream subscribes at its first pull and
 * may read before it does, so nobody outside the operation knows when a change can no longer be missed. A subscription
 * that calls another one passes on neither its place nor its word: the id says which of them speaks.
 */
const Listener = Context.Reference<(operation: string) => Effect.Effect<void>>('notrecode/Following', {
  defaultValue: () => () => Effect.void,
})

/** Said by a subscription once, when no change after this moment is missed. */
export const following = (operation: { readonly id: string }): Effect.Effect<void> => Effect.flatMap(Listener, tell => tell(operation.id))

/** Runs `tell` when the subscription `operation`, read by `stream`, says it follows. */
export const onFollowing =
  (operation: string, tell: Effect.Effect<void>) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    Stream.provideService(stream, Listener, said => (said === operation ? tell : Effect.void))
