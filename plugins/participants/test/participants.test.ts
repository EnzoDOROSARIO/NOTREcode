import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import {
  makeParticipantsPlugin,
  operations,
  ParticipantsOptions,
  participantsAnnounce,
  participantsAvatar,
  participantsGet,
  participantsList,
  participantsNickname,
  participantsResolve,
  participantsSet,
  participantsSetFor,
} from '@notrecode/participants'
import { settingsOf } from '@notrecode/participants/settings'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { SqlClient } from 'effect/sql'

/** The 1×1 PNG artifacts' tests use: a real image whose magic bytes say `image/png`. */
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const as = (id: string, kind: 'human' | 'agent' = 'human'): Invocation => (kind === 'human' ? human(id) : agent(id))
const alice = as('alice')
const bob = as('bob')
/** A caller from another installation: the kernel resolved its `installation` from the signed capability. */
const peerCaller = human('mine', { installation: 'did:key:zPeer', correlationId: 'corr-peer' })

const database = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    return SqlitePlatform.node({ filename: path.join(yield* fs.makeTempDirectoryScoped(), 'participants.db') })
  }),
).pipe(Layer.provideMerge(NodeServices.layer))

const countRows = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly rows: number }>`SELECT COUNT(*) AS rows FROM ${sql.literal(table)}`

    return rows[0]?.rows ?? -1
  })

describe('participant profiles', () => {
  it.effect('get with no stored row answers the default name, kind, initials and a stable color', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      const profile = yield* kernel.invoke(participantsGet, {}).pipe(withInvocation(alice))
      assert.deepInclude(profile, {
        participant: 'alice',
        installation: null,
        kind: 'human',
        name: 'alice',
        defaultName: 'alice',
        source: 'default',
        nickname: null,
        initials: 'AL',
        avatar: null,
        updatedAt: null,
      })
      assert.deepInclude(['cobalt', 'green', 'ink'], profile.color)
      assert.strictEqual(profile.color, profile.color)
    }).pipe(Effect.provide(database)),
  )

  it.effect('set stores the caller’s own name, get reads it back, and null clears it to the default', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      const named = yield* kernel.invoke(participantsSet, { name: 'Alice B' }).pipe(withInvocation(alice))
      assert.deepInclude(named, { participant: 'alice', name: 'Alice B', defaultName: 'alice', source: 'custom', initials: 'AB' })
      assert.isNotNull(named.updatedAt)
      assert.strictEqual((yield* kernel.invoke(participantsGet, { participant: 'alice' })).name, 'Alice B')
      const cleared = yield* kernel.invoke(participantsSet, { name: null }).pipe(withInvocation(alice))
      assert.deepInclude(cleared, { name: 'alice', source: 'default', updatedAt: null })
    }).pipe(Effect.provide(database)),
  )

  it.effect('a nickname changes only the caller’s view, and removing it restores the other participant’s own name', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      yield* kernel.invoke(participantsSet, { name: 'Alice B' }).pipe(withInvocation(alice))
      const nicknamed = yield* kernel.invoke(participantsNickname, { participant: 'alice', name: 'Al' }).pipe(withInvocation(bob))
      assert.deepInclude(nicknamed, { participant: 'alice', name: 'Al', source: 'nickname', nickname: 'Al' })
      assert.deepInclude(yield* kernel.invoke(participantsGet, { participant: 'alice' }).pipe(withInvocation(alice)), {
        name: 'Alice B',
        source: 'custom',
        nickname: null,
      })
      assert.strictEqual((yield* kernel.invoke(participantsGet, { participant: 'alice' }).pipe(withInvocation(bob))).name, 'Al')
      const listed = yield* kernel.invoke(participantsList, {}).pipe(withInvocation(bob))
      assert.deepStrictEqual(
        listed.profiles.map(profile => [profile.participant, profile.name]),
        [['alice', 'Al']],
      )
      const removed = yield* kernel.invoke(participantsNickname, { participant: 'alice', name: null }).pipe(withInvocation(bob))
      assert.deepInclude(removed, { name: 'Alice B', source: 'custom', nickname: null })
    }).pipe(Effect.provide(database)),
  )

  it.effect('a peer cannot edit a profile here, a peer announce stores the signed caller, and setFor refuses a peer target', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      const denied = yield* Effect.flip(kernel.invoke(participantsSet, { name: 'Peer' }).pipe(withInvocation(peerCaller)))
      assert.isTrue(denied._tag === 'ParticipantsDenied')
      if (denied._tag === 'ParticipantsDenied') assert.include(denied.hint, 'home')

      const localAnnounce = yield* Effect.flip(kernel.invoke(participantsAnnounce, { resource: 'thread:t1', name: 'Nope' }).pipe(withInvocation(alice)))
      assert.isTrue(localAnnounce._tag === 'ParticipantsDenied')

      const announced = yield* kernel
        .invoke(participantsAnnounce, { resource: 'thread:t1', name: 'Mine From Afar', color: 'green' })
        .pipe(withInvocation(peerCaller))
      assert.deepInclude(announced, { participant: 'mine', stored: true })
      assert.deepInclude(yield* kernel.invoke(participantsGet, { participant: 'mine' }).pipe(withInvocation(alice)), {
        participant: 'mine',
        installation: 'did:key:zPeer',
        kind: 'peer',
        name: 'Mine From Afar',
        source: 'peer',
        color: 'green',
      })

      const refused = yield* Effect.flip(kernel.invoke(participantsSetFor, { participant: 'mine', name: 'Mallory' }).pipe(withInvocation(alice)))
      assert.isTrue(refused._tag === 'ParticipantsDenied')
      const local = yield* kernel.invoke(participantsSetFor, { participant: 'local', name: 'Ada Lovelace' }).pipe(withInvocation(alice))
      assert.deepInclude(local, { participant: 'local', name: 'Ada Lovelace', source: 'custom', initials: 'AL' })
    }).pipe(Effect.provide(database)),
  )

  it.effect('an avatar is content-addressed, served back as base64, refused when it is not an image, and collected when unused', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      const stored = yield* kernel.invoke(participantsSet, { avatar: { mediaType: 'image/png', base64: pngBase64 } }).pipe(withInvocation(alice))
      const hash = stored.avatar?.hash ?? ''
      assert.match(hash, /^sha256:[0-9a-f]{64}$/)
      assert.deepInclude(stored.avatar, { mediaType: 'image/png' })
      const served = yield* kernel.invoke(participantsAvatar, { hash })
      assert.deepStrictEqual(served, { mediaType: 'image/png', base64: pngBase64 })

      const svg = Base64.encode(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
      const notAnImage = yield* Effect.flip(kernel.invoke(participantsSet, { avatar: { mediaType: 'image/png', base64: svg } }).pipe(withInvocation(alice)))
      assert.isTrue(notAnImage._tag === 'ParticipantsInputInvalid')
      if (notAnImage._tag === 'ParticipantsInputInvalid') assert.include(notAnImage.hint, 'PNG')

      const oversized = new Uint8Array(70 * 1024)
      oversized.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const tooLarge = yield* Effect.flip(
        kernel.invoke(participantsSet, { avatar: { mediaType: 'image/png', base64: Base64.encode(oversized) } }).pipe(withInvocation(alice)),
      )
      assert.isTrue(tooLarge._tag === 'ParticipantsInputInvalid')
      if (tooLarge._tag === 'ParticipantsInputInvalid') assert.include(tooLarge.hint, '64')

      yield* kernel.invoke(participantsSet, { avatar: null }).pipe(withInvocation(alice))
      const gone = yield* Effect.flip(kernel.invoke(participantsAvatar, { hash }))
      assert.isTrue(gone._tag === 'ParticipantsNotFound')
      assert.strictEqual(yield* countRows('participant_avatars'), 0)
    }).pipe(Effect.provide(database)),
  )

  it.effect('resolve keeps the order of the ids it was given and refuses more than 200, with a recovery hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      const resolved = yield* kernel.invoke(participantsResolve, { ids: ['agent:x', 'local'] })
      assert.deepStrictEqual(
        resolved.profiles.map(profile => [profile.participant, profile.kind]),
        [
          ['agent:x', 'agent'],
          ['local', 'human'],
        ],
      )
      assert.strictEqual(resolved.profiles[0]?.name, 'x')
      const tooMany = yield* Effect.flip(kernel.invoke(participantsResolve, { ids: Array.from({ length: 201 }, (_, index) => `p${index}`) }))
      assert.isTrue(tooMany._tag === 'ParticipantsInputInvalid')
      if (tooMany._tag === 'ParticipantsInputInvalid') assert.include(tooMany.hint, 'participants.get')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an agent is named by its configured agent name, and a nickname still wins (D47)', () =>
    Effect.gen(function* () {
      class AgentNotFound extends Schema.TaggedError<AgentNotFound>()('AgentNotFound', { id: Schema.String }) {}
      const agentsGet = defineOperation({
        id: 'agents.get',
        kind: 'query',
        input: Schema.Struct({ id: Schema.String }),
        output: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
        error: AgentNotFound,
      })
      const directory = definePlugin({
        id: 'agents-fixture',
        version: '1.0.0',
        operations: [agentsGet],
        setup: Effect.succeed([
          contribute(agentsGet).impl({
            name: 'fixture',
            strength: 'default',
            run: input => (input.id === 'didi' ? Effect.succeed({ id: 'didi', name: 'Didi' }) : Effect.fail(new AgentNotFound({ id: input.id }))),
          }),
        ]),
      })
      const kernel = yield* makeKernel([directory, makeParticipantsPlugin()])
      const resolved = yield* kernel.invoke(participantsResolve, { ids: ['agent:didi', 'agent:gone'] }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        resolved.profiles.map(profile => [profile.participant, profile.name, profile.defaultName, profile.initials]),
        [
          ['agent:didi', 'Didi', 'Didi', 'DI'],
          ['agent:gone', 'gone', 'gone', 'GO'],
        ],
      )
      yield* kernel.invoke(participantsNickname, { participant: 'agent:didi', name: 'Dee' }).pipe(withInvocation(alice))
      assert.strictEqual((yield* kernel.invoke(participantsGet, { participant: 'agent:didi' }).pipe(withInvocation(alice))).name, 'Dee')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a storage failure is reported as ParticipantsStorageFailure, never as a successful write', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeParticipantsPlugin()])
      yield* kernel.invoke(participantsGet, {})
      const sql = yield* SqlClient.SqlClient
      yield* sql`DROP TABLE participant_profiles`
      yield* sql`CREATE VIEW participant_profiles AS SELECT 1`
      const failed = yield* Effect.flip(kernel.invoke(participantsSet, { name: 'Broken' }).pipe(withInvocation(alice)))
      assert.isTrue(failed._tag === 'ParticipantsStorageFailure')
      if (failed._tag === 'ParticipantsStorageFailure') assert.include(failed.hint, 'dataDir')
    }).pipe(Effect.provide(database)),
  )
})

describe('participant device names', () => {
  it.effect('a confirmed device’s name becomes the default name of its did, without the relay plugin being imported', () =>
    Effect.gen(function* () {
      const devicesConfirm = defineOperation({
        id: 'devices.confirm',
        kind: 'mutation',
        input: Schema.Struct({ id: Schema.String }),
        output: Schema.Struct({ did: Schema.String, name: Schema.String }),
      })
      const deviceFixture = definePlugin({
        id: 'device-fixture',
        version: '1.0.0',
        operations: [devicesConfirm],
        setup: Effect.succeed([
          contribute(devicesConfirm).impl({
            name: 'fixture',
            strength: 'default',
            run: () => Effect.succeed({ did: 'did:key:z6Mkabcdef', name: 'Pixel 9' }),
          }),
        ]),
      })
      const kernel = yield* makeKernel([deviceFixture, makeParticipantsPlugin()])
      yield* kernel.invoke(devicesConfirm, { id: 'd1' })
      const profile = yield* kernel.invoke(participantsGet, { participant: 'did:key:z6Mkabcdef' }).pipe(withInvocation(alice))
      assert.deepInclude(profile, { participant: 'did:key:z6Mkabcdef', kind: 'device', name: 'Pixel 9', source: 'default' })
    }).pipe(Effect.provide(database)),
  )
})

describe('invitation guest names', () => {
  it.effect('a guest is Guest N in the order it joined the installation, and only the owner sees its id', () =>
    Effect.gen(function* () {
      const webRedeem = defineOperation({
        id: 'web.redeem',
        kind: 'mutation',
        input: Schema.Struct({ code: Schema.String }),
        output: Schema.Struct({ participant: Schema.Struct({ id: Schema.String, kind: Schema.String }) }),
      })
      const redeemFixture = definePlugin({
        id: 'redeem-fixture',
        version: '1.0.0',
        operations: [webRedeem],
        setup: Effect.succeed([
          contribute(webRedeem).impl({ name: 'fixture', strength: 'default', run: ({ code }) => Effect.succeed({ participant: { id: code, kind: 'human' } }) }),
        ]),
      })
      const kernel = yield* makeKernel([redeemFixture, makeParticipantsPlugin()])
      const joined = ['guest:inv_bbbbbbbbbbbbbbbb:1', 'guest:inv_aaaaaaaaaaaaaaaa:1', 'guest:inv_bbbbbbbbbbbbbbbb:2']
      for (const code of joined) yield* kernel.invoke(webRedeem, { code })
      // A second sign-in of the first guest keeps its number.
      yield* kernel.invoke(webRedeem, { code: 'guest:inv_bbbbbbbbbbbbbbbb:1' })
      const ids = [...joined, 'guest:inv_cccccccccccccccc:1']
      const asOwner = yield* kernel.invoke(participantsResolve, { ids }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        asOwner.profiles.map(profile => [profile.name, profile.source, profile.handle]),
        [
          ['Guest 1', 'default', 'guest:inv_bbbbbbbbbbbbbbbb:1'],
          ['Guest 2', 'default', 'guest:inv_aaaaaaaaaaaaaaaa:1'],
          ['Guest 3', 'default', 'guest:inv_bbbbbbbbbbbbbbbb:2'],
          ['Guest', 'default', 'guest:inv_cccccccccccccccc:1'],
        ],
      )
      assert.strictEqual(asOwner.profiles[0]?.initials, 'G1')
      const asGuest = yield* kernel
        .invoke(participantsResolve, { ids })
        .pipe(withInvocation(as('guest:inv_aaaaaaaaaaaaaaaa:1')), Effect.provideService(CallerGrant, new Set([participantsResolve.id])))
      assert.deepStrictEqual(
        asGuest.profiles.map(profile => [profile.name, profile.handle]),
        [
          ['Guest 1', null],
          ['Guest 2', null],
          ['Guest 3', null],
          ['Guest', null],
        ],
      )
    }).pipe(Effect.provide(database)),
  )
})

describe('participant exposures and settings', () => {
  it.effect('every operation ships one exposure entry: seven tools with a CLI and the peer-only announce internal', () =>
    Effect.gen(function* () {
      const exposureBase = definePlugin({
        id: 'exposure-base',
        version: '1.0.0',
        operations: [toolsExposed],
        setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
      })
      const kernel = yield* makeKernel([exposureBase, makeParticipantsPlugin()])
      const entries = yield* kernel.invoke(toolsExposed, {})
      const own = entries.flatMap(entry => ('operation' in entry && entry.operation.startsWith('participants.') ? [entry] : []))
      assert.deepStrictEqual(
        own.map(entry => entry.operation).sort(),
        operations.map(operation => operation.id).sort(),
        'an operation that is neither exposed nor internal is unclassified',
      )
      const tools = own.flatMap(entry => (entry._tag === 'Tool' ? [entry] : []))
      assert.lengthOf(tools, 7)
      for (const tool of tools) {
        assert.isDefined(tool.cli, `${tool.operation} generates a notre command`)
        assert.isDefined(tool.render, `${tool.operation} renders text`)
      }
      assert.strictEqual(own.find(entry => entry.operation === 'participants.announce')?._tag, 'Internal')
    }).pipe(Effect.provide(database)),
  )

  it('the settings defaults are 64 KiB avatars, 1 000 peer profiles and peer avatars accepted', () => {
    assert.deepStrictEqual(settingsOf(Schema.decodeUnknownSync(ParticipantsOptions)({})), {
      maxAvatarBytes: 65_536,
      maxPeerProfiles: 1_000,
      acceptPeerAvatars: true,
    })
  })
})
