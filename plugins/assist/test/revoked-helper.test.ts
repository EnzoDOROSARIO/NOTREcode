import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type DeviceCredentials, PairingLinks, pairDevice, RelaySocket, relayCryptoLayer } from '@notrecode/relay/client'
import { devicesList, devicesPair, devicesRevoke, relayServe } from '@notrecode/relay/contracts'
import { serveRelay } from '@notrecode/relay/node'
import { relayPlugin } from '@notrecode/relay'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { fsRead } from '@notrecode/tools-core/contracts'
import { connect } from '@notrecode/transport/client'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { Socket } from 'effect/socket'

/**
 * A helper's device reaches `fs.read` by literal grant (as an assist scope grants it), outside the exposure groups the
 * relay's own device guard selects. Revoking it from another kernel on the same database, the way `notre devices revoke`
 * runs in another process, must refuse its very next call, not the one after the session's periodic re-read.
 */
const environment = Layer.mergeAll(NodeServices.layer, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer)

const clientOf = (credentials: DeviceCredentials) =>
  connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))

describe('a helper device granted fs.read by literal id', () => {
  it.live(
    'is refused on its next call once another process revoked it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'assist-revoked-' })
        yield* fs.writeFileString(path.join(root, 'hello.txt'), 'hello world\n')
        const database = path.join(root, 'relay.db')
        const relay = yield* serveRelay({})
        // An hour between the session's own re-reads: only a per-call check can refuse the next call in time.
        const settings = { url: relay.wsUrl, appUrl: 'https://app.notrecode.test/', revocationCheckSeconds: 3_600 }
        const services = yield* Layer.build(Layer.mergeAll(Workspace.layer(root), ShellJobs.layer, SqlitePlatform.node({ filename: database })))
        const host = yield* makeKernel([toolsCorePlugin(), relayPlugin(settings)]).pipe(Effect.provide(services))
        const connected = yield* Deferred.make<void>()
        yield* host.stream(relayServe, {}).pipe(
          Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
          Effect.forkScoped,
        )
        yield* Deferred.await(connected)

        const pairing = yield* host.invoke(devicesPair, { expose: ['fs.read'] })
        const credentials = yield* pairDevice({ link: Option.getOrThrow(PairingLinks.parse(pairing.link)), name: 'helper' })
        const client = yield* clientOf(credentials)
        const read = yield* client.invoke(fsRead, { path: 'hello.txt' })
        assert.include(JSON.stringify(read), 'hello world')

        // The second kernel opens its own connection to the same database: its revocation reaches the host only there.
        const other = yield* makeKernel([relayPlugin(settings)]).pipe(Effect.provide(yield* Layer.build(SqlitePlatform.node({ filename: database }))))
        const device = (yield* other.invoke(devicesList, {})).devices[0]
        if (device === undefined) return yield* Effect.die('the paired device is missing from the other kernel’s list')
        yield* other.invoke(devicesRevoke, { id: device.id, confirm: true })

        const refused = yield* Effect.flip(client.invoke(fsRead, { path: 'hello.txt' }))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'this device was revoked')
      }).pipe(Effect.scoped, Effect.provide(environment)),
    // Real loopback relay, two handshakes and SQLite: well under the budget on a loaded machine.
    20_000,
  )
})
