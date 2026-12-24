import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { capabilitiesAccept, capabilitiesGrant, federatedOperations, installationInfo, resourcesResolve, ResourceIds } from '@notrecode/federation/contracts'
import { startInstallation } from '@notrecode/federation/node'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Path, Stream } from 'effect'
import { Base64Url } from 'effect/encoding'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { devicesList, devicesPair, devicesRevoke, relayPair, relayServe } from '../src/contracts.ts'
import { installationAddress } from '../src/host.ts'
import { serveRelay } from '../src/node.ts'
import { makeRelayHttpClient, PeerUrls } from '../src/peer.ts'
import { relayPlugin } from '../src/plugin.ts'

const text = (value: string) => ({ _tag: 'Text' as const, text: value })

/** Every frame the relay forwarded, and the bytes inside each base64url payload, as the relay could read them. */
const relayView = (frames: ReadonlyArray<{ readonly text: string }>) =>
  frames.flatMap(frame => {
    const payloads = [frame.text]
    const data = /"data":"([A-Za-z0-9_-]*)"/.exec(frame.text)?.[1] ?? (frame.text.startsWith('{') ? undefined : frame.text)
    const decoded = data === undefined ? undefined : Base64Url.decode(data)
    if (decoded?._tag === 'Success') payloads.push(new TextDecoder('latin1').decode(decoded.success))
    return payloads
  })

/**
 * Two installations, neither with a reachable URL: B publishes a `relays://` URL and holds the relay connection; A pairs
 * with B through the relay and dials B's federation app through it.
 */
const twoInstallationsBehindNat = Effect.fnUntraced(function* (onB: ReadonlyArray<Plugin> = []) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-relay-peers-' })
  const frames: Array<{ readonly from: 'host' | 'client'; readonly text: string }> = []
  const relay = yield* serveRelay({ tap: frame => frames.push(frame) })
  const b = yield* startInstallation({
    databasePath: path.join(directory, 'b.sqlite'),
    plugins: [relayPlugin({ url: relay.wsUrl }), ...onB],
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
  const webSocket = yield* Socket.WebSocketConstructor
  /** Every signed body A sent to B through the relay, as B's peer app received it. */
  const sentBodies: Array<{ readonly path: string; readonly body: Uint8Array }> = []
  const a = yield* startInstallation({
    databasePath: path.join(directory, 'a.sqlite'),
    plugins: [relayPlugin({})],
    peerHttpClient: options =>
      Effect.map(makeRelayHttpClient({ underlying: options.client, identity: options.identity, webSocket }), viaRelay =>
        HttpClient.make(request => {
          const target = PeerUrls.parse(request.url)
          if (target !== undefined && request.body._tag === 'Uint8Array') sentBodies.push({ path: target.path, body: request.body.body })
          return viaRelay.execute(request)
        }),
      ),
  })

  return { relay, frames, a, b, sentBodies }
})

describe('installations federate through the relay (VT8)', () => {
  // Two SQLite installations, a loopback relay, and a handshake (X25519, HKDF, AES-GCM, Ed25519 on WebCrypto) per HTTP
  // exchange: no sleeps, but several round trips on a loaded machine.
  it.live(
    'A pairs with B through the relay, then posts, lists and watches B`s thread with no public URL; the relay sees only ciphertext',
    () =>
      Effect.gen(function* () {
        const { relay, frames, a, b, sentBodies } = yield* twoInstallationsBehindNat()
        assert.match(b.url, /^relay:\/\/127\.0\.0\.1:\d+\/v1\/rendezvous\/[A-Za-z0-9_-]+\/did:key:z/)
        assert.deepStrictEqual(yield* b.kernel.invoke(installationInfo, {}), { did: b.did, url: b.url })

        const pairing = yield* b.kernel.invoke(devicesPair, { peer: true })
        assert.deepStrictEqual(pairing.expose, [], 'a peer installation gets no transport operations by default')
        const peer = yield* a.kernel.invoke(relayPair, { link: pairing.link, name: 'laptop A' })
        assert.deepStrictEqual({ installation: peer.installation, url: peer.url }, { installation: b.did, url: b.url })
        const devices = yield* b.kernel.invoke(devicesList, {})
        assert.deepStrictEqual(
          devices.devices.map(device => [device.did, device.name]),
          [[a.did, 'laptop A']],
          'B lists A by its own installation did',
        )

        const bob = yield* b.participant('bob')
        const alice = yield* a.participant('alice')
        const thread = yield* b.kernel.invoke(threadsCreate, { title: 'behind two NATs' })
        const resource = ResourceIds.of({ owner: b.did, thread: thread.id })
        const invitation = yield* b.kernel.invoke(capabilitiesGrant, { resource, grantee: alice.id, operations: [...federatedOperations], ttlMs: 60_000 })
        assert.strictEqual(invitation.host.record.url, b.url, 'the invitation carries the relay URL')
        yield* a.kernel.invoke(capabilitiesAccept, invitation)
        assert.strictEqual((yield* a.kernel.invoke(resourcesResolve, { resource }))._tag, 'Remote')

        const asAlice = withInvocation({ participant: alice, scope: {}, correlationId: 'relay-peer' })
        const watched = yield* Deferred.make<string>()
        yield* a.kernel.stream(messagesWatch, { thread: resource }).pipe(
          Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
          Stream.runForEach(message => (message.author.id === bob.id ? Deferred.succeed(watched, JSON.stringify(message.parts)) : Effect.void)),
          asAlice,
          Effect.forkScoped,
        )
        const sent = yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('secret plan from A')] }).pipe(asAlice)
        assert.strictEqual(sent.seq, 1)
        yield* b.kernel
          .invoke(messagesSend, { thread: resource, parts: [text('ack from B')] })
          .pipe(withInvocation({ participant: bob, scope: {}, correlationId: 'relay-owner' }))
        const listed = yield* a.kernel.invoke(messagesList, { thread: resource }).pipe(asAlice)
        assert.deepStrictEqual(
          listed.messages.map(message => message.parts),
          [[text('secret plan from A')], [text('ack from B')]],
        )
        assert.strictEqual(yield* Deferred.await(watched), JSON.stringify([text('ack from B')]), "B's message reached A's watch through the relay")

        // Exchanges reuse an idle channel: five more calls open no relay channel (and run no handshake).
        const opensBefore = (yield* relay.connections).client
        for (let index = 0; index < 5; index += 1) yield* a.kernel.invoke(messagesList, { thread: resource }).pipe(asAlice)
        assert.strictEqual((yield* relay.connections).client - opensBefore, 0, 'sequential exchanges reuse one pooled channel')

        const seen = relayView(frames).join('\n')
        for (const plaintext of ['secret plan from A', 'ack from B', 'messages.send', 'federation/call', alice.id, 'signature'])
          assert.notInclude(seen, plaintext, `the relay never sees ${plaintext}`)
        assert.isAbove(frames.length, 0)
        assert.isAbove(yield* relay.rooms, 0)

        // The HTTPS route and the relay share one replay cache: a signed call accepted through the relay is refused on B's
        // loopback route (an attacker who captured it there), and the reverse.
        const accepted = sentBodies.find(sent => sent.path === '/federation/call')
        if (accepted === undefined) return assert.fail('A sent a signed call through the relay')
        const replayed = yield* HttpClient.HttpClient.pipe(
          Effect.flatMap(client =>
            client.execute(HttpClientRequest.post(`${b.boundUrl}/federation/call`).pipe(HttpClientRequest.bodyUint8Array(accepted.body, 'application/json'))),
          ),
          Effect.flatMap(response => Effect.map(response.json, body => ({ status: response.status, body: JSON.stringify(body) }))),
          Effect.provide(FetchHttpClient.layer),
        )
        assert.strictEqual(replayed.status, 403)
        assert.include(replayed.body, 'nonce was already used')

        // B revokes A: the next exchange is refused at the handshake.
        const revoked = devices.devices[0]
        if (revoked === undefined) return assert.fail('A is paired')
        yield* b.kernel.invoke(devicesRevoke, { id: revoked.id, confirm: true })
        const refused = yield* Effect.flip(a.kernel.invoke(messagesList, { thread: resource }).pipe(asAlice))
        assert.include(JSON.stringify(refused), 'revoked')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(Socket.layerWebSocketConstructorGlobal)),
    15_000,
  )

  // Same cost as above: two SQLite installations and a few WebCrypto handshakes on a loaded machine.
  it.live(
    'a watch A stops ends on B too, even when nothing is being sent',
    () =>
      Effect.gen(function* () {
        const stopped = yield* Deferred.make<void>()
        const watchProbe = definePlugin({
          id: 'fixture-watch-probe',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(messagesWatch).around({
              name: 'probe',
              wrap: next => input => next(input).pipe(Stream.ensuring(Deferred.succeed(stopped, undefined))),
            }),
          ]),
        })
        const { a, b } = yield* twoInstallationsBehindNat([watchProbe])
        const pairing = yield* b.kernel.invoke(devicesPair, { peer: true })
        yield* a.kernel.invoke(relayPair, { link: pairing.link, name: 'laptop A' })
        const alice = yield* a.participant('alice')
        const thread = yield* b.kernel.invoke(threadsCreate, { title: 'watched from afar' })
        const resource = ResourceIds.of({ owner: b.did, thread: thread.id })
        const invitation = yield* b.kernel.invoke(capabilitiesGrant, { resource, grantee: alice.id, operations: [...federatedOperations], ttlMs: 60_000 })
        yield* a.kernel.invoke(capabilitiesAccept, invitation)

        const watching = yield* Deferred.make<void>()
        const watch = yield* a.kernel.stream(messagesWatch, { thread: resource }).pipe(
          Stream.runForEach(() => Deferred.succeed(watching, undefined)),
          withInvocation({ participant: alice, scope: {}, correlationId: 'relay-watch' }),
          Effect.forkScoped,
        )
        yield* Deferred.await(watching)
        assert.isFalse(yield* Deferred.isDone(stopped), 'B still watches while A reads')
        yield* Fiber.interrupt(watch)
        yield* Deferred.await(stopped)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(Socket.layerWebSocketConstructorGlobal)),
    15_000,
  )
})
