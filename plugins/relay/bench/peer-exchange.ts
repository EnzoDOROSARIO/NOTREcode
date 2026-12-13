import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { capabilitiesAccept, capabilitiesGrant, federatedOperations, ResourceIds } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { withInvocation } from '@notrecode/kernel/invocation'
import { messagesList, threadsCreate } from '@notrecode/threads/contracts'
import { Clock, Console, Deferred, Effect, FileSystem, Path, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { devicesPair, relayPair, relayServe } from '../src/contracts.ts'
import { installationAddress } from '../src/host.ts'
import { serveRelay } from '../src/node.ts'
import { makeRelayHttpClient, PeerUrls } from '../src/peer.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * Federation calls between two installations through a loopback relay: `exchanges` sequential `messages.list` from A to
 * B, once with a relay channel (and its X25519 handshake) per HTTP exchange, once reusing idle channels. Reports
 * wall time per exchange and how many channels the relay opened. Run: `node plugins/relay/bench/peer-exchange.ts`.
 */
const exchanges = 50

const run = (reuse: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-relay-bench-' })
    const relay = yield* serveRelay({})
    const b = yield* startInstallation({
      databasePath: path.join(directory, 'b.sqlite'),
      plugins: [relayPlugin({ url: relay.wsUrl })],
      publicUrl: identity =>
        Effect.map(installationAddress(identity).pipe(Effect.provide(relayCryptoLayer)), address =>
          PeerUrls.format({ relay: relay.wsUrl, rendezvous: address.rendezvous, installation: identity.did }),
        ),
    })
    const connected = yield* Deferred.make<void>()
    yield* b.kernel.stream(relayServe, {}).pipe(
      Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
      Effect.forkScoped,
    )
    yield* Deferred.await(connected)
    const a = yield* startInstallation({
      databasePath: path.join(directory, 'a.sqlite'),
      plugins: [relayPlugin({})],
      peerHttpClient: options => makeRelayHttpClient({ underlying: options.client, identity: options.identity, reuse }),
    })
    yield* a.kernel.invoke(relayPair, { link: (yield* b.kernel.invoke(devicesPair, { peer: true })).link })
    const alice = yield* a.participant('alice')
    const thread = yield* b.kernel.invoke(threadsCreate, { title: 'bench' })
    const resource = ResourceIds.of({ owner: b.did, thread: thread.id })
    yield* a.kernel.invoke(
      capabilitiesAccept,
      yield* b.kernel.invoke(capabilitiesGrant, { resource, grantee: alice.id, operations: [...federatedOperations], ttlMs: 600_000 }),
    )
    const list = a.kernel.invoke(messagesList, { thread: resource }).pipe(withInvocation({ participant: alice, scope: {}, correlationId: 'bench' }))
    yield* list
    const before = (yield* relay.connections).client
    const started = yield* Clock.currentTimeMillis
    for (let index = 0; index < exchanges; index += 1) yield* list
    const elapsed = (yield* Clock.currentTimeMillis) - started
    yield* Console.log(
      `${reuse ? 'reuse     ' : 'per-call  '} ${exchanges} exchanges: ${elapsed} ms, ${(elapsed / exchanges).toFixed(2)} ms/exchange, ${(yield* relay.connections).client - before} relay channels opened`,
    )
  }).pipe(Effect.scoped)

Effect.gen(function* () {
  yield* run(false)
  yield* run(true)
}).pipe(Effect.provide(NodeServices.layer), Effect.provide(Socket.layerWebSocketConstructorGlobal), NodeRuntime.runMain)
