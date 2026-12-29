import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { PersonalFields } from '@notrecode/runtime-contracts/personal-fields'
import { ConfigProvider, Effect, FileSystem, Layer, Path } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { configSet, configValues, ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'
import { ConfigHistory } from '../src/history.ts'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

const builtins = withConfigBuiltin(builtinPlugins)
const registry = SettingsCatalog.make({ builtins })

/** A fresh installation home on disk, and the service over its file store. */
const setup = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-values-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(path.join(project, '.notrecode'), { recursive: true })
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const service = yield* makeConfigService({
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(true),
      env: () => undefined,
      secretExists: () => Effect.succeed(false),
      installedPlugins: Effect.succeed(null),
      history: yield* ConfigHistory.file(path.join(home, 'data', 'config-history.json')),
      home,
    })

    return { service, home }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | import('effect').Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 30_000)

describe('config.values', () => {
  it('answers only the settings the plugins declared for the page, and only their values', () => {
    const declared = registry.settings.filter(definition => definition.page === true)
    assert.isAtLeast(declared.length, 20, 'the plugins declare what their views draw')
    for (const definition of declared) {
      // A declared name is a field of its plugin, so the registry knows it, and the page never draws a secret.
      assert.isDefined(registry.find(definition.info.key), `${definition.info.key} is a field of its plugin`)
      assert.isFalse(definition.info.secret, `${definition.info.key} is not a secret`)
      // Declared settings are not kept per person: `config.values` answers each of them the same way for every caller.
      assert.isFalse(PersonalFields.covers(definition.info.key), `${definition.info.key} is not a per-person setting`)
    }
    // A setting nobody declared stays out, so the answer carries no value the page does not draw.
    assert.isFalse(declared.some(definition => definition.info.key === 'server.port'))

    return Effect.void
  })

  live('serves the installation values through the kernel, and one thread value over them', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-config-values-runtime-' })
      const home = path.join(root, 'home')
      yield* fs.makeDirectory(home, { recursive: true })
      const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_TRUST_ALL: '1' } }))

      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = 'thread-values'
        yield* kernel.invoke(configSet, { key: 'annotations.showSent', value: false })
        yield* kernel.invoke(configSet, { key: 'annotations.showSent', value: true, scope: 'thread', thread })

        const installation = yield* kernel.invoke(configValues, {})
        assert.strictEqual(installation.values['annotations.showSent'], false)
        assert.strictEqual(installation.values['threads.listSort'], 'recent', 'an unset one carries its default, not its layers')
        assert.isUndefined(installation.values['server.port'], 'a setting the page does not draw stays out')

        const one = yield* kernel.invoke(configValues, { thread })
        assert.strictEqual(one.values['annotations.showSent'], true, 'the thread’s own value over the installation’s')
        assert.isUndefined(one.values['web.theme'], 'a setting no thread may set stays out of a thread read')
      }).pipe(Effect.provide(local({ project: null, builtins: () => builtins, pluginLoad: 'off' }).pipe(Layer.provide(environment))))
    }),
  )

  live('leaves out a switched-off plugin’s keys instead of failing the whole read', () =>
    Effect.gen(function* () {
      const { service } = yield* setup()
      assert.isDefined((yield* service.values({})).values['host-monitor.statusMeters'])

      yield* service.set({ key: 'host-monitor.enabled', value: false })
      const off = yield* service.values({})
      assert.isUndefined(off.values['host-monitor.statusMeters'], 'a switched-off plugin’s keys are absent')
      assert.strictEqual(off.values['threads.listSort'], 'recent', 'and the other plugins still arrive')
    }),
  )

  live('answers a write without its layers, and reads again once it changed', () =>
    Effect.gen(function* () {
      const { service } = yield* setup()
      const before = yield* service.values({})
      assert.deepStrictEqual((yield* service.values({})).values, before.values)

      yield* service.set({ key: 'threads.listSort', value: 'title' })
      const written = (yield* service.values({})).values['threads.listSort']
      assert.strictEqual(written, 'title')
      // A value, not `config.get`'s setting: no source, no layers, nothing else than what the page draws.
      assert.isFalse(typeof written === 'object' && written !== null && 'source' in written)
    }),
  )
})
