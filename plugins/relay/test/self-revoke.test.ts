import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'

import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsList } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Scope, Stream } from 'effect'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { pairDevice, RelaySocket } from '../src/client.ts'
import { devicesList, devicesPair, devicesRevoke, devicesSelf, relayServe } from '../src/contracts.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { relayPlugin } from '../src/plugin.ts'

/**
 * A paired device managing itself: it lists the installation's devices, finds its own row — the one a device panel
 * marks "self", the row `devices.self` answers for — revokes that row with `devices.revoke`, and is refused on its next
 * call with the re-pair hint while the installation's other devices keep working.
 */

/** `@default` reads threads and answers the calling device its own row; the runtime passes its real `exposureOf`. */
const expandExposure = (options: { readonly expose: ReadonlyArray<string> }) =>
  options.expose.flatMap(entry => (entry === '@default' ? ['threads.list', 'threads.get', 'devices.self'] : [entry]))

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'relay.db') })
  }).pipe(Effect.provide(NodeServices.layer)),
)

const environment = Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const provided = <A, E, R extends Layer.Success<typeof environment> | Scope.Scope>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(environment))

const installation = Effect.gen(function* () {
  const relay = yield* serveRelay({})
  const kernel = yield* makeKernelWithBus([threadsPlugin, relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', expandExposure })])
  const connected = yield* Deferred.make<void>()
  yield* kernel.stream(relayServe, {}).pipe(
    Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
    Effect.forkScoped,
  )
  yield* Deferred.await(connected)

  /** Pairs a device with the exposure its own link carried: `devices.list` and `devices.revoke` are entries of `@admin`. */
  const pair = (name: string, expose: ReadonlyArray<string> = ['@default']) =>
    Effect.gen(function* () {
      const pairing = yield* kernel.invoke(devicesPair, { expose })
      const link = PairingLinks.parse(pairing.link)
      if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
      const credentials = yield* pairDevice({ link: link.value, name })
      const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

      return { credentials, client }
    })
  return { kernel, pair }
})

describe('a paired device revoking itself', () => {
  it.live(
    'lists its own row, revokes it, and is refused next while the other device keeps working',
    () =>
      provided(
        Effect.gen(function* () {
          const { kernel, pair } = yield* installation
          const phone = yield* pair('phone', ['@default', 'devices.list', 'devices.revoke'])
          const tablet = yield* pair('tablet')
          assert.deepStrictEqual((yield* tablet.client.invoke(threadsList, {})).threads, [])

          const listed = yield* phone.client.invoke(devicesList, {})
          assert.deepStrictEqual(
            listed.devices.map(device => device.name),
            ['tablet', 'phone'],
          )
          // The row a device panel marks "self" is the caller's own: the one whose did is the participant its calls run
          // as, which is also the row `devices.self` answers with.
          const mine = listed.devices.filter(device => device.did === phone.client.participant.id)
          assert.lengthOf(mine, 1)
          const self = mine[0]
          if (self === undefined) throw new Error('no row for the calling device')
          const itself = yield* phone.client.invoke(devicesSelf, {})
          assert.deepStrictEqual([self.id, self.name, self.did, self.revokedAt], [itself.id, 'phone', itself.did, null])

          // Revoking itself writes the row and ends the calling session, so this call is the last thing that session
          // carries: the answer races a closing channel, and what proves the revocation is the state below, not it.
          yield* phone.client.invoke(devicesRevoke, { id: self.id, confirm: true }).pipe(Effect.ignore)

          // Nothing reconnects the closed session: the device's next call is refused before it runs, with the hint.
          yield* phone.client.status.pipe(
            Stream.filter(status => status === 'closed'),
            Stream.runHead,
          )
          const refused = yield* Effect.flip(phone.client.invoke(threadsList, {}))
          assert.strictEqual(refused._tag, 'Unauthenticated')
          assert.include(refused._tag === 'Unauthenticated' ? refused.reason : '', 'pair it again with notre pair')
          const reconnect = yield* Effect.flip(
            connect(RelaySocket.url(phone.credentials), { token: phone.credentials.token }).pipe(Effect.provide(RelaySocket.layer(phone.credentials))),
          )
          assert.strictEqual(reconnect._tag, 'Unauthenticated')

          // The other device is untouched: it still calls, and only the revoked row left the list.
          assert.deepStrictEqual((yield* tablet.client.invoke(threadsList, {})).threads, [])
          assert.deepStrictEqual(
            (yield* kernel.invoke(devicesList, {})).devices.map(device => device.name),
            ['tablet'],
          )
          assert.isNotNull((yield* kernel.invoke(devicesList, { includeRevoked: true })).devices.find(device => device.name === 'phone')?.revokedAt)
        }),
      ),
    20_000,
  )
})
