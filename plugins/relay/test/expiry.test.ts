import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { devicesList, devicesPair, devicesSelf, relayServe } from '@maocode/relay/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { node } from '@maocode/storage-sqlite/node'
import { connect } from '@maocode/transport/client'
import { Clock, Deferred, Duration, Effect, Layer, Option, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { Socket } from 'effect/socket'
import { TestClock } from 'effect/testing'
import { relayCryptoLayer } from '../src/channel.ts'
import { type DeviceCredentials, pairDevice, RelaySocket } from '../src/client.ts'
import { PairingLinks } from '../src/link.ts'
import { serveRelay } from '../src/node.ts'
import { PairOptions } from '../src/pair-options.ts'
import { relayPlugin } from '../src/plugin.ts'
import { deviceRefusal, makeDeviceStore, migrations } from '../src/store.ts'

const database = node({ filename: ':memory:' })

const deviceDid = 'did:key:z6MkdeviceForExpiryTests'

/** A device row through the real store, no sockets: the lifetime and the approval grant travel from the pairing. */
const pairedDevice = (options: { readonly deviceTtlMs: number | null; readonly approve: boolean; readonly did?: string }) =>
  Effect.gen(function* () {
    yield* migrate({ plugin: 'relay', migrations })
    const store = makeDeviceStore(yield* SqlClient.SqlClient)
    const pairing = yield* store.createPairing({
      expose: ['@default'],
      ttlMs: 600_000,
      deviceTtlMs: options.deviceTtlMs,
      approve: options.approve,
      confirm: false,
    })
    const completed = yield* store.completePairing({ pairing: pairing.id, did: options.did ?? deviceDid, name: 'phone', sas: '0000-0000' })
    if (completed === undefined) throw new Error('the pairing did not complete')
    return { store, pairing, device: completed.device }
  })

describe('a paired device lifetime', () => {
  it.effect('is copied from the pairing and expires at that instant, not before', () =>
    Effect.gen(function* () {
      const paired = yield* pairedDevice({ deviceTtlMs: 3_600_000, approve: false })
      const now = yield* Clock.currentTimeMillis
      assert.strictEqual(paired.device.expiresAt, now + 3_600_000)
      assert.isUndefined(deviceRefusal(paired.device, now))
      // The pairing link keeps its own, shorter lifetime: only the device gets the new column.
      assert.strictEqual(paired.pairing.expiresAt, now + 600_000)
      assert.strictEqual(paired.pairing.deviceExpiresAt, now + 3_600_000)

      yield* TestClock.adjust(Duration.minutes(59))
      const early = yield* paired.store.byDid(deviceDid)
      if (early === undefined) throw new Error('the device disappeared')
      assert.isUndefined(deviceRefusal(early, yield* Clock.currentTimeMillis))

      yield* TestClock.adjust(Duration.minutes(1))
      const late = yield* paired.store.byDid(deviceDid)
      if (late === undefined) throw new Error('the device disappeared')
      assert.strictEqual(deviceRefusal(late, yield* Clock.currentTimeMillis), 'expired')
    }).pipe(Effect.provide(database), Effect.provide(relayCryptoLayer)),
  )

  it.effect('sqlite keeps a lasting device and the list shows the expiry and the approval grant', () =>
    Effect.gen(function* () {
      const paired = yield* pairedDevice({ deviceTtlMs: null, approve: true })
      assert.isNull(paired.device.expiresAt)
      assert.isTrue(paired.device.approve)
      yield* TestClock.adjust(Duration.days(400))
      const listed = (yield* paired.store.list(false))[0]
      if (listed === undefined) throw new Error('the device is not listed')
      assert.isNull(listed.expiresAt, 'a device without a lifetime never expires')
      assert.isTrue(listed.approve)
      assert.isUndefined(deviceRefusal(listed, yield* Clock.currentTimeMillis))
    }).pipe(Effect.provide(database), Effect.provide(relayCryptoLayer)),
  )

  it.effect('every call of an expired device is refused with the recovery path, before any session check', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([relayPlugin({ url: 'wss://relay.test', appUrl: 'https://app.maocode.test/' })])
      const store = makeDeviceStore(yield* SqlClient.SqlClient)
      const pairing = yield* store.createPairing({ expose: ['@default'], ttlMs: 600_000, deviceTtlMs: 60_000, approve: false, confirm: false })
      yield* store.completePairing({ pairing: pairing.id, did: deviceDid, name: 'phone', sas: '0000-0000' })
      const asDevice = withInvocation({ participant: { id: deviceDid, kind: 'human' }, scope: {}, correlationId: 'expiry-test' })

      // The device reaches its own row while its lifetime runs.
      const self = yield* kernel.invoke(devicesSelf, {}).pipe(asDevice)
      assert.strictEqual(self.did, deviceDid)

      yield* TestClock.adjust(Duration.seconds(61))
      const refused = yield* Effect.flip(kernel.invoke(devicesSelf, {}).pipe(asDevice))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'expired')
      // The hint routes the owner to a new pairing instead of a dead end.
      assert.include(refused._tag === 'OperationDenied' ? refused.hint : '', 'operations.explain')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(devicesList, {}).pipe(asDevice)))._tag, 'OperationDenied')
    }).pipe(Effect.scoped, Effect.provide(database), Effect.provide(relayCryptoLayer)),
  )
})

describe('an expired device at the relay', () => {
  // Real loopback sockets, crypto and SQLite: a handshake and a reconnect, well under a second.
  it.live(
    'reconnecting is refused with the recovery hint, exactly like a revoked device',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay()
        const kernel = yield* makeKernel([relayPlugin({ url: relay.wsUrl, appUrl: 'https://app.maocode.test/', revocationCheckSeconds: 3_600 })])
        const connected = yield* Deferred.make<void>()
        yield* kernel.stream(relayServe, {}).pipe(
          Stream.runForEach(event => (event._tag === 'Connected' ? Deferred.succeed(connected, undefined) : Effect.void)),
          Effect.forkScoped,
        )
        yield* Deferred.await(connected)
        const pairing = yield* kernel.invoke(devicesPair, { expose: ['devices.self'], deviceTtlSeconds: 3_600 })
        assert.isNotNull(pairing.deviceExpiresAt)
        assert.isAbove(pairing.deviceExpiresAt ?? 0, pairing.expiresAt, 'the device outlives its pairing link')
        const link = PairingLinks.parse(pairing.link)
        if (Option.isNone(link)) throw new Error(`unparseable pairing link ${pairing.link}`)
        const credentials: DeviceCredentials = yield* pairDevice({ link: link.value, name: 'phone' })
        const client = yield* connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials)))
        assert.strictEqual((yield* client.invoke(devicesSelf, {})).name, 'phone')

        // Time passes: the row is past its expiry, while the open session is still inside its 1-hour check.
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE relay_devices SET expires_at = ${(yield* Clock.currentTimeMillis) - 1_000} WHERE did = ${client.participant.id}`
        const refused = yield* Effect.flip(
          connect(RelaySocket.url(credentials), { token: credentials.token }).pipe(Effect.provide(RelaySocket.layer(credentials))),
        )
        assert.strictEqual(refused._tag, 'Unauthenticated')
        assert.include(refused._tag === 'Unauthenticated' ? refused.reason : '', 'expired')
        assert.include(refused._tag === 'Unauthenticated' ? refused.reason : '', 'mao pair')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(database, Socket.layerWebSocketConstructorGlobal, relayCryptoLayer))),
    10_000,
  )
})

describe('`mao pair` scope presets and lifetime parsing', () => {
  it.effect('presets name exposure sets; an unknown value stays an operation id', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(PairOptions.exposeOf(undefined), ['@default'])
      assert.deepStrictEqual(PairOptions.exposeOf('drive'), ['@default'])
      assert.deepStrictEqual(PairOptions.exposeOf('ui'), ['@default', '@ui'])
      assert.deepStrictEqual(PairOptions.exposeOf('admin'), ['@default', '@ui', '@admin'])
      assert.include(PairOptions.exposeOf('view'), 'threads.list')
      assert.notInclude(PairOptions.exposeOf('view'), '@default', 'a viewer does not get the default mutation set')
      assert.deepStrictEqual(PairOptions.exposeOf('ui,shell.run'), ['@default', '@ui', 'shell.run'])
      assert.deepStrictEqual(PairOptions.exposeOf(' view , drive '), [...PairOptions.exposeOf('view'), '@default'])
      assert.deepStrictEqual([...PairOptions.presets], ['view', 'drive', 'ui', 'admin'])
    }),
  )

  it.effect('durations parse to seconds and refuse what devices.pair would reject', () =>
    Effect.sync(() => {
      assert.strictEqual(PairOptions.parseExpires('3600'), 3_600)
      assert.strictEqual(PairOptions.parseExpires('90'), 90)
      assert.strictEqual(PairOptions.parseExpires('30m'), 1_800)
      assert.strictEqual(PairOptions.parseExpires('2h'), 7_200)
      assert.strictEqual(PairOptions.parseExpires('7d'), 604_800)
      assert.strictEqual(PairOptions.parseExpires('1d12h'), 129_600)
      assert.strictEqual(PairOptions.parseExpires(undefined), undefined)
      assert.strictEqual(PairOptions.parseExpires('2 hours'), 'invalid')
      assert.strictEqual(PairOptions.parseExpires('-5m'), 'invalid')
      assert.deepStrictEqual(PairOptions.ttlProblem(30).pipe(Option.getOrUndefined), '--expires must be at least 60s (one minute)')
      assert.deepStrictEqual(PairOptions.ttlProblem(31_536_001).pipe(Option.getOrUndefined), '--expires must be at most 365d')
      assert.deepStrictEqual(PairOptions.ttlProblem('invalid').pipe(Option.getOrUndefined), '--expires takes seconds or a duration like 30m, 2h or 7d')
      assert.isTrue(Option.isNone(PairOptions.ttlProblem(undefined)))
      assert.isTrue(Option.isNone(PairOptions.ttlProblem(7_200)))
    }),
  )
})
