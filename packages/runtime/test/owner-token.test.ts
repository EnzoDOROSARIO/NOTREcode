import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Redacted, Schema, type Scope } from 'effect'
import { exposureOf, OwnerTokens, ownerAuthorityOf } from '../src/index.ts'
import { layerEnvSecrets, Secrets } from '../src/secrets.ts'
import { scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const owner = { id: 'owner', kind: 'human' as const }
const ConfigJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

describe('which addresses may mint an owner token', () => {
  it('allows loopback and the tailnet, refuses an address anyone else can reach', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', 'app.localhost', '::1', '[::1]', '100.64.0.2', '100.127.255.254', 'box.tail1234.ts.net'])
      assert.isTrue(OwnerTokens.isConnectableHost(host), host)
    for (const host of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.1', '100.63.0.1', '100.128.0.1', 'example.com', 'store.ts.net.evil'])
      assert.isFalse(OwnerTokens.isConnectableHost(host), host)
  })
})

/**
 * Pins the credential scope the zero-config serve path relies on: a minted owner token adds the UI and admin groups, the
 * two approval-mode ids and `profiles.create` — none of them in a static group, so the served owner page can read and set
 * a thread's mode and save a profile from Settings — and nothing else widens. `server.expose` stays every other
 * credential's ceiling, and a public bind never gets the owner's groups.
 */
describe('the exposure the minted owner credential gets', () => {
  const minted = {
    host: '127.0.0.1',
    expose: ['@default'],
    tokens: [{ token: 'secret:SERVER_OWNER', participant: owner }],
  }

  it('adds exactly @default, @ui, @admin, the two approval-mode ids and profiles.create, only for a minted credential on a reachable-only bind with the built-in exposure', () => {
    const authority = ownerAuthorityOf({ server: minted })
    assert.isDefined(authority)
    assert.strictEqual(authority.participantId, 'owner')
    assert.deepStrictEqual(
      [...authority.granted].sort(),
      [...exposureOf(['@default', '@ui', '@admin']), 'approvals.getMode', 'approvals.setMode', 'profiles.create'].sort(),
    )
    assert.includeMembers([...authority.granted], ['approvals.getMode', 'approvals.setMode'], 'the owner page reads and sets the thread mode')
    // Settings › Profile's Create form: no static group hands out a profile write, so the served owner page needs this id.
    assert.isFalse(exposureOf(['@default', '@ui', '@admin']).includes('profiles.create'), 'no static group carries profiles.create')

    for (const host of ['localhost', '::1', '100.64.0.2', 'box.tail1234.ts.net']) assert.isDefined(ownerAuthorityOf({ server: { ...minted, host } }), host)
    for (const host of ['0.0.0.0', '192.168.1.5', '10.0.0.1', 'example.com']) assert.isUndefined(ownerAuthorityOf({ server: { ...minted, host } }), host)
    for (const expose of [['@default', '@ui'], ['@ui'], ['@admin'], ['@default', '@tools']])
      assert.isUndefined(ownerAuthorityOf({ server: { ...minted, expose } }), expose.join(','))
    assert.isUndefined(ownerAuthorityOf({ server: { ...minted, tokens: [{ token: 'secret:ALICE', participant: owner }] } }), 'no minted owner token')
  })
})

describe('the owner server token', () => {
  live(
    'mints a 0600 secret once, records only its reference, and resolves it without an exported variable',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* dirs.writeJson(dirs.installationFile, { server: { host: '127.0.0.1' } })
        const first = yield* OwnerTokens.ensure({ home: dirs.home, participant: owner })
        assert.deepInclude(first, { minted: true, token: `secret:${OwnerTokens.alias}`, participant: owner })

        const config = yield* Schema.decodeUnknownEffect(ConfigJson)(yield* fs.readFileString(dirs.installationFile))
        assert.deepStrictEqual(config['server'], { host: '127.0.0.1', tokens: [{ token: `secret:${OwnerTokens.alias}`, participant: owner }] })
        const secretFile = path.join(dirs.home, 'secrets', OwnerTokens.alias)
        const info = yield* fs.stat(secretFile)
        assert.strictEqual(info.mode & 0o777, 0o600, 'the token file is owner-readable only')
        const value = yield* fs.readFileString(secretFile)
        assert.match(value, /^[0-9a-f]{64}$/u)
        assert.notInclude(yield* fs.readFileString(dirs.installationFile), value, 'the value is never written into config')
        assert.notInclude(JSON.stringify(first), value, 'the operation returns the reference, not the value')

        const again = yield* OwnerTokens.ensure({ home: dirs.home, participant: owner })
        assert.deepInclude(again, { minted: false, token: `secret:${OwnerTokens.alias}` })

        const resolved = yield* Effect.flatMap(Effect.service(Secrets), secrets => secrets.resolve(`secret:${OwnerTokens.alias}`)).pipe(
          Effect.provide(
            layerEnvSecrets({ homeSecrets: path.join(dirs.home, 'secrets') }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
          ),
        )
        assert.strictEqual(Redacted.value(resolved), value, 'the runtime resolves the minted token after a restart')
      }),
    10_000,
  )
})
