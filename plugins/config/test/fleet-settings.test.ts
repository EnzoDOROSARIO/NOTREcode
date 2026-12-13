import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins, runtimeSettings } from '@notrecode/runtime'
import { Effect, Option } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'

const registry = SettingsCatalog.make({ builtins: withConfigBuiltin(builtinPlugins) })

/** A record-only store, so one write can be read back as the JSON the installation file holds. */
const memoryService = Effect.fn('fleet settings service')(function* () {
  const store = yield* ConfigStores.memory([])
  const service = yield* makeConfigService({
    registry,
    store,
    project: null,
    projectActive: () => Effect.succeed(true),
    env: () => undefined,
    secretExists: () => Effect.succeed(false),
    installedPlugins: Effect.succeed(null),
  })

  return { service, document: store.read({ scope: 'installation' }) }
})

describe('fleet settings', () => {
  it('registers the fleet command limit, test command and disk floor, on the key both tables read', () => {
    const timeout = registry.byKey.get('fleet.commandTimeoutMs')?.info
    assert.deepInclude(timeout, { key: 'fleet.commandTimeoutMs', plugin: 'runtime', apply: 'reconnect', hasDefault: true, default: 120_000 })
    assert.include(timeout?.description, 'fleet.run')

    const testCommand = registry.byKey.get('fleet.testCommand')?.info
    assert.deepInclude(testCommand, { key: 'fleet.testCommand', plugin: 'runtime', apply: 'reconnect', hasDefault: false })
    assert.include(testCommand?.description, '{file}')

    const disk = registry.byKey.get('fleet.minFreeDiskMb')?.info
    assert.deepInclude(disk, { key: 'fleet.minFreeDiskMb', plugin: 'runtime', apply: 'reconnect', hasDefault: true, default: 8192 })

    // The runtime reads the same table, so a change rebuilds the hosted plugin instead of needing a restart.
    for (const key of ['fleet.commandTimeoutMs', 'fleet.testCommand', 'fleet.minFreeDiskMb'])
      assert.strictEqual(runtimeSettings[key]?.apply, 'reconnect', `${key} applies on the next generation`)
  })

  it.effect('config set writes the test command under fleet.testCommand and refuses one with no {file}', () =>
    Effect.gen(function* () {
      const { service, document } = yield* memoryService()
      const command = ['pnpm', 'exec', 'vitest', 'run', '{file}']
      const set = yield* service.set({ key: 'fleet.testCommand', value: command })
      assert.deepInclude(set, { key: 'fleet.testCommand', scope: 'installation', value: command, apply: 'reconnect', restartRequired: false })
      assert.deepStrictEqual(Option.getOrNull(yield* document), { fleet: { testCommand: command } })

      const refused = yield* Effect.flip(service.set({ key: 'fleet.testCommand', value: ['node'] }))
      assert.strictEqual(refused._tag, 'ConfigValueInvalid')
      assert.include(refused.message, '{file}')
      assert.deepStrictEqual(Option.getOrNull(yield* document), { fleet: { testCommand: command } }, 'the refused write left the file alone')
    }),
  )

  it.effect('config search fleet finds all three of them', () =>
    Effect.gen(function* () {
      const { service } = yield* memoryService()
      const found = new Set((yield* service.search({ query: 'fleet' })).hits.map(hit => hit.setting.key))
      for (const key of ['fleet.commandTimeoutMs', 'fleet.testCommand', 'fleet.minFreeDiskMb']) assert.isTrue(found.has(key), `search finds ${key}`)
    }),
  )
})
