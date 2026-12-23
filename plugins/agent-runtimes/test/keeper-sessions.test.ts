import * as NodeSocket from '@effect/platform-node/NodeSocket'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, Option, Scope } from 'effect'
import { serveSessions } from '../src/keeper/sessions.ts'

/**
 * A keeper exits when its scope is closed, and that closes its server, which waits for every connection. On 2026-12-24 a
 * fleet host held seven keepers that had finished days before: a server had connected while they left, and nobody had
 * opened, so nobody closed, that connection.
 */
describe('a keeper that leaves', () => {
  it.live('closes a connection no session opened, so it can exit', () =>
    Effect.gen(function* () {
      const keeper = yield* Scope.make()
      const accepted = yield* Deferred.make<void>()
      const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 }).pipe(Scope.provide(keeper))
      // Accepted and never opened, as when the keeper leaves before the session gets that far.
      yield* serveSessions({
        server,
        connection: Effect.serviceOption(NodeSocket.NetSocket),
        session: () => Effect.andThen(Deferred.succeed(accepted, undefined), Effect.never),
      }).pipe(Scope.provide(keeper))
      const { address } = server
      if (address._tag !== 'InetAddressV4') return assert.fail(`the server listens on ${address._tag}`)
      const client = yield* NodeSocket.makeNet({ host: '127.0.0.1', port: address.port })
      yield* client.reader
      yield* (yield* client.writer).write('a Hello nobody reads\n')
      yield* Deferred.await(accepted)

      const closed = yield* Scope.close(keeper, Exit.void).pipe(Effect.timeoutOption('5 seconds'))
      assert.isTrue(Option.isSome(closed), 'the server still waits for the connection')
    }).pipe(Effect.scoped),
  )
})
