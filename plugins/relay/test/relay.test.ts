import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { human } from '@notrecode/kernel-test/invocation'
import { Deferred, Effect, Exit, FileSystem, Layer, Option, Path, Queue, Scope, Stream } from 'effect'
import { Base64Url } from 'effect/encoding'
import { Socket } from 'effect/socket'
import { type DeviceCredentials, pairDevice, RelaySocket } from '../src/client.ts'
import { relayCryptoLayer } from '../src/channel.ts'
import { devicesList, devicesPair, devicesRevoke, devicesSelf, type RelayEvent, relayServe, relayStatus } from '../src/contracts.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'

const owner = human('owner', { correlationId: 'relay-test' })

/** `@default` reads threads; `@admin` may also create them. The runtime passes its real `exposureOf`. */
const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'threads.get', 'devices.self'] : entry === '@admin' ? ['threads.create'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

/** A Node relay on loopback, an installation kernel holding the outbound connection, and every frame the relay forwarded. */
const installation = Effect.gen(function* () {
  const frames: Array<{ readonly from: 'host' | 'client'; readonly text: string }> = []
  const relay = yield* serveRelay({ tap: frame => frames.push(frame) })
  const kernel = yield* makeKernelWithBus([
    threadsPlugin,
    relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', expandExposure, revocationCheckSeconds: 1 }),
  ])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  const pair = (expose?: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const pairing = yield* kernel.invoke(devicesPair, expose === undefined ? {} : { expose })

      const link = PairingLinks.parse(pairing.link)
      if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
      return { pairing, link: link.value }
    })
  return { relay, kernel, frames, pair }
})

const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

/** Every forwarded frame as the relay saw it, plus the bytes inside each base64url payload. */
const relayView = (frames: ReadonlyArray<{ readonly text: string }>) =>
  frames.flatMap(frame => {
    const payloads = [frame.text]
    const data = /"data":"([A-Za-z0-9_-]*)"/.exec(frame.text)?.[1] ?? (frame.text.startsWith('{') ? undefined : frame.text)
    const decoded = data === undefined ? undefined : Base64Url.decode(data)
    if (decoded?._tag === 'Success') payloads.push(new TextDecoder('latin1').decode(decoded.success))
    return payloads
  })

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

describe('relay end to end', () => {
  // Real loopback sockets, X25519/HKDF/AES-GCM/Ed25519 on WebCrypto and SQLite: a few handshakes, well under a second.
  it.live(
    'pairs a device, then a transport client calls threads.list through the relay; the relay sees only ciphertext',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, frames, pair } = yield* installation
          const { pairing, link } = yield* pair()
          assert.include(pairing.link, 'https://app.notrecode.test/#')
          assert.include(pairing.qr, '█')
          const credentials = yield* pairDevice({ link, name: 'phone' })

          const devices = (yield* kernel.invoke(devicesList, {})).devices
          assert.strictEqual(devices.length, 1)
          assert.strictEqual(devices[0]?.name, 'phone')
          assert.deepStrictEqual(devices[0]?.expose, ['@default'])

          const title = 'Quarterly launch plan, eyes only'
          yield* kernel.invoke(threadsCreate, { title }).pipe(withInvocation(owner))
          const client = yield* clientOf(credentials)
          assert.strictEqual(client.participant.id, devices[0]?.did)
          const threads = yield* client.invoke(threadsList, {})
          assert.deepStrictEqual(
            threads.threads.map(thread => thread.title),
            [title],
          )
          const status = yield* kernel.invoke(relayStatus, {})
          assert.strictEqual(status.connection, 'connected')
          assert.strictEqual(status.sessions, 1)

          const seen = relayView(frames)
          assert.isAbove(seen.length, 6)
          for (const secret of [credentials.token, credentials.seed, link.secret, title, 'threads.list', 'Hello', '"token"'])
            assert.isFalse(
              seen.some(text => text.includes(secret)),
              `the relay saw ${secret.slice(0, 12)}…`,
            )
        }),
      ),
    10_000,
  )

  it.live(
    'a device gets @default only; @admin operations are denied unless the pairing granted them',
    () =>
      provided(
        Effect.gen(function* () {
          const { pair } = yield* installation
          const plain = yield* pairDevice({ link: (yield* pair()).link, name: 'phone' })
          const denied = yield* Effect.flip((yield* clientOf(plain)).invoke(threadsCreate, { title: 'nope' }))
          assert.strictEqual(denied._tag, 'OperationDenied')
          const admin = yield* pairDevice({ link: (yield* pair(['@default', '@admin'])).link, name: 'laptop' })
          const created = yield* (yield* clientOf(admin)).invoke(threadsCreate, { title: 'granted' })
          assert.strictEqual(created.title, 'granted')
        }),
      ),
    10_000,
  )

  it.live(
    'a pairing link pairs exactly one device',
    () =>
      provided(
        Effect.gen(function* () {
          const { pair } = yield* installation
          const { link } = yield* pair()
          yield* pairDevice({ link, name: 'first' })
          const exit = yield* Effect.exit(pairDevice({ link, name: 'second' }))
          assert.isTrue(Exit.isFailure(exit))
        }),
      ),
    10_000,
  )

  it.live(
    'a revoked device is cut off and refused on reconnect',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, pair } = yield* installation
          const credentials = yield* pairDevice({ link: (yield* pair()).link, name: 'phone' })
          const client = yield* clientOf(credentials)
          yield* client.invoke(threadsList, {})
          const device = (yield* kernel.invoke(devicesList, {})).devices[0]
          if (device === undefined) throw new Error('no device')
          yield* kernel.invoke(devicesRevoke, { id: device.id, confirm: true })
          // The open session closes at once; the reconnect is refused, which ends the client for good.
          yield* client.status.pipe(
            Stream.filter(status => status === 'closed'),
            Stream.runHead,
          )
          const cutOff = yield* Effect.flip(client.invoke(threadsList, {}))
          assert.strictEqual(cutOff._tag, 'Unauthenticated')
          const refused = yield* Effect.flip(clientOf(credentials))
          assert.strictEqual(refused._tag, 'Unauthenticated')
          assert.include(refused._tag === 'Unauthenticated' ? refused.reason : '', 'revoked')
          assert.strictEqual((yield* kernel.invoke(devicesList, {})).devices.length, 0)
          assert.isNotNull((yield* kernel.invoke(devicesList, { includeRevoked: true })).devices[0]?.revokedAt)
        }),
      ),
    10_000,
  )

  it.live(
    'a paired device sees itself with devices.self and revokes itself; a caller that is no device is refused',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, pair } = yield* installation
          const credentials = yield* pairDevice({ link: (yield* pair()).link, name: 'phone' })
          const client = yield* clientOf(credentials)
          const self = yield* client.invoke(devicesSelf, {})
          assert.deepInclude(self, { name: 'phone', expose: ['@default'], revokedAt: null })
          assert.strictEqual(self.did, client.participant.id)

          const notADevice = yield* Effect.flip(kernel.invoke(devicesSelf, {}).pipe(withInvocation(owner)))
          assert.include(notADevice.message, 'owner is not a paired device')

          const revoked = yield* client.invoke(devicesSelf, { revoke: true })
          assert.isNotNull(revoked.revokedAt)
          yield* client.status.pipe(
            Stream.filter(status => status === 'closed'),
            Stream.runHead,
          )
          assert.strictEqual((yield* kernel.invoke(devicesList, {})).devices.length, 0)
          assert.strictEqual((yield* Effect.flip(clientOf(credentials)))._tag, 'Unauthenticated')
        }),
      ),
    10_000,
  )

  it.live(
    'frames recorded at the relay and replayed into a new session are refused',
    () =>
      provided(
        Effect.gen(function* () {
          const { relay, frames, pair, kernel } = yield* installation
          const credentials = yield* pairDevice({ link: (yield* pair()).link, name: 'phone' })
          const before = frames.length
          yield* (yield* clientOf(credentials)).invoke(threadsList, {})
          const recorded = frames.slice(before).filter(frame => frame.from === 'client')
          assert.isAbove(recorded.length, 2)

          // An attacker at the relay opens its own client socket and replays the device's hello, auth and Hello records.
          const closed = yield* Deferred.make<number>()
          const makeWebSocket = yield* Socket.WebSocketConstructor
          const replayer = makeWebSocket(`${relay.wsUrl}/v1/rendezvous/${credentials.rendezvous}?role=client`)
          replayer.addEventListener('close', event => Deferred.doneUnsafe(closed, Exit.succeed(event.code ?? 0)))
          replayer.addEventListener('open', () => {
            for (const frame of recorded) replayer.send(frame.text)
          })
          assert.strictEqual(yield* Deferred.await(closed), 4403)
          assert.strictEqual((yield* kernel.invoke(relayStatus, {})).sessions, 1, 'only the genuine session ever authenticated')
        }),
      ),
    10_000,
  )

  it.live(
    'the installation reconnects after the relay restarts, and devices reach it again',
    () =>
      provided(
        Effect.gen(function* () {
          const relayScope = yield* Scope.make()
          const first = yield* serveRelay({}).pipe(Scope.provide(relayScope))
          const kernel = yield* makeKernelWithBus([threadsPlugin, relayPlugin({ url: first.wsUrl, appUrl: 'https://app.notrecode.test/', expandExposure })])
          const events = yield* Queue.unbounded<RelayEvent>()
          yield* kernel.stream(relayServe, {}).pipe(
            Stream.runForEach(event => Queue.offer(events, event)),
            Effect.forkScoped,
          )
          const until = (tag: RelayEvent['_tag']) => Queue.take(events).pipe(Effect.repeat({ until: event => event._tag === tag }))
          yield* until('Connected')
          yield* Scope.close(relayScope, Exit.void)
          yield* until('Disconnected')
          yield* serveRelay({ port: Number(new URL(first.url).port) })
          yield* until('Connected')
          const link = PairingLinks.parse((yield* kernel.invoke(devicesPair, {})).link)
          const credentials = yield* pairDevice({ link: Option.getOrThrow(link), name: 'phone' })
          assert.deepStrictEqual((yield* (yield* clientOf(credentials)).invoke(threadsList, {})).threads, [])
        }),
      ),
    10_000,
  )
})
