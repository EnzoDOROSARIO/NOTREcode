import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Deferred, Effect, FileSystem, Path } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { startInstallation } from '../src/node.ts'
import { peersAsk } from '../src/peer-contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { as } from './harness.ts'

/**
 * Every request this installation makes to a peer has a deadline (`plugins.builtin.federation.config.peerTimeoutMs`, 10 000 ms by default).
 * Without one, a peer that accepts the connection and never answers — wedged, out of memory, behind a black-holing
 * proxy — holds the caller's fiber for as long as the socket stays open: a `peers.ask`, a thread read, a watch.
 */

/**
 * A peer that is up (the socket is accepted) and answers only when the test lets it: an `Effect.never` handler leaves the
 * connection open at teardown, so a deferred answer stands in for "this peer never answers within the budget".
 */
const wedgedPeer = Effect.gen(function* () {
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', gracefulShutdownTimeout: 0 })
  const answered = yield* Deferred.make<void>()
  yield* Effect.forkScoped(server.serve(Effect.flatMap(Deferred.await(answered), () => Effect.succeed(HttpServerResponse.text('too late')))))

  return { url: HttpServer.formatAddress(server.address), answer: Deferred.succeed(answered, undefined) }
})

/** A URL nothing listens on: bound once to name a free port, then closed, so the peer is simply not running. */
const absentPeer = Effect.scoped(Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => HttpServer.formatAddress(server.address)))

const startLocal = (databasePath: string, peerTimeoutMs: number) => startInstallation({ databasePath, federation: { peerTimeoutMs } })

type Local = Effect.Success<ReturnType<typeof startLocal>>

/** Asks the installation at `url` what it shares, signed as this installation: the shape discovery and probes use. */
const ask = (installation: Local, url: string) =>
  installation.kernel
    .invoke(peersAsk, { url, operation: 'peers.offers', input: {} })
    .pipe(as({ id: installation.did, kind: 'human', installation: installation.did }))

const localDb = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-peer-timeout-' })

    return path.join(directory, `${name}.sqlite`)
  })

describe.concurrent('federation: every peer request has a deadline', () => {
  it.live('a peer that accepts and never answers fails as unreachable at the budget, never hangs', () =>
    Effect.gen(function* () {
      const installation = yield* startLocal(yield* localDb('local'), 200)
      const peer = yield* wedgedPeer

      // No deadline on the test side: the operation must settle by itself, so a missing timeout fails here as a hang.
      const rejected = yield* Effect.flip(ask(installation, peer.url))

      yield* peer.answer
      assert.strictEqual(rejected._tag, 'HostUnreachable')
      if (rejected._tag !== 'HostUnreachable') return
      assert.include(rejected.url, peer.url)
      assert.include(rejected.reason, '200 ms')
      assert.include(rejected.hint, 'running `notre serve`?')
      assert.include(rejected.hint, 'Raise plugins.builtin.federation.config.peerTimeoutMs for slow links.')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a peer that is not listening is unreachable at once, with the cause it gave', () =>
    Effect.gen(function* () {
      const installation = yield* startLocal(yield* localDb('absent'), 10_000)
      const url = yield* absentPeer

      const rejected = yield* Effect.flip(ask(installation, url))

      assert.strictEqual(rejected._tag, 'HostUnreachable')
      if (rejected._tag !== 'HostUnreachable') return
      // The budget is the backstop, not the first explanation: a refused connection keeps its own reason.
      assert.notInclude(rejected.reason, 'did not answer within')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
