import { Effect, Option, Scope } from 'effect'
import type { Socket, SocketServer } from 'effect/socket'

/**
 * Runs one session per connection, all in the caller's scope: when the keeper leaves, its sessions close with it.
 *
 * Every accepted connection is closed with that scope, also one whose session never opened it. A session that starts while
 * the keeper leaves is interrupted before it opens its socket; Effect's server closes only the sockets somebody opened,
 * yet waits for all of them, so the keeper had finished, had removed its record and still never exited, deaf to SIGTERM
 * (seven on one fleet host for 2 to 5 days, each with one unread Hello, 2026-12-24).
 */
export const serveSessions = Effect.fn('keeper sessions')(function* <E, R>(input: {
  readonly server: SocketServer.SocketServer['Service']
  /** The system's own connection behind the socket being served, read where a session starts. */
  readonly connection: Effect.Effect<Option.Option<{ readonly destroySoon: () => void }>>
  readonly session: (socket: Socket.Socket) => Effect.Effect<void, E, R>
}) {
  const scope = yield* Effect.scope
  yield* Effect.forkScoped(
    input.server.run(socket =>
      Effect.gen(function* () {
        const connection = yield* input.connection
        // `destroySoon` still sends what a session wrote last.
        if (Option.isSome(connection))
          yield* Scope.addFinalizer(
            scope,
            Effect.sync(() => connection.value.destroySoon()),
          )
        yield* Effect.forkIn(input.session(socket), scope)
      }),
    ),
  )
})
