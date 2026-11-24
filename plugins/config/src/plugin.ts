import { contribute, definePlugin, KernelHandle, type KernelHandleShape } from '@maocode/kernel'
import { type BuiltinPlugin, ConfigStore, LiveConfig, RuntimeConfig, Secrets, TrustStore } from '@maocode/runtime'
import { Config, ConfigProvider, Context, Effect, Layer, Option, Schema, Stream } from 'effect'
import {
  configChanges,
  configDiff,
  configExport,
  configGet,
  configImport,
  configLocation,
  configSchema,
  configSearch,
  configSet,
  configUnset,
  configWrite,
  operations,
} from './contracts.ts'
import type { Applied } from './contracts.ts'
import { SettingsCatalog } from './registry.ts'
import { makeConfigService } from './service.ts'
import { ConfigStores } from './store.ts'

export interface ConfigPluginOptions {
  /** The built-in list the runtime booted with: their switches and config Schemas become settings. */
  readonly builtins: ReadonlyArray<BuiltinPlugin>
  /** Where documents live. Default: the runtime's `ConfigStore` (the one it boots and live-reloads from). */
  readonly store?: Layer.Layer<ConfigStore>
}

/** The plugin manager's installed list, when an operation serves it; `null` keeps an export working without one. */
const installedFrom = (handle: KernelHandleShape) =>
  Effect.gen(function* () {
    const kernel = yield* handle.current
    const operations = yield* kernel.operations
    if (!operations.some(operation => operation.id === 'plugins.list')) return null
    const listed = yield* kernel.invokeEncoded('plugins.list', {})
    return yield* Schema.decodeUnknownEffect(Schema.Json)(listed)
  }).pipe(
    Effect.catchCause(cause =>
      Effect.as(Effect.logWarning('plugins.list failed; the export carries no installed plugin list. Check `mao ops run plugins.list`.', cause), null),
    ),
  )

/**
 * Settings as operations (`config.*`) over a `ConfigStore`. Reads what the runtime reads at boot, through the same
 * rules, so `config.get` names where every effective value came from.
 */
export const configPlugin = (options: ConfigPluginOptions) =>
  definePlugin({
    id: 'config',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const runtime = yield* RuntimeConfig
      const trust = yield* TrustStore
      const secrets = yield* Secrets
      const handle = yield* KernelHandle
      const runtimeStore = yield* Effect.serviceOption(ConfigStore)
      const store =
        options.store !== undefined
          ? Context.get(yield* Layer.build(options.store), ConfigStore)
          : Option.isSome(runtimeStore)
            ? runtimeStore.value
            : yield* ConfigStores.file({ home: runtime.home, dataDir: runtime.dataDir })
      // Writes through the runtime's own store apply to the running generation; a separate store only saves.
      const live = options.store === undefined ? yield* Effect.serviceOption(LiveConfig) : Option.none()
      const applyLive = Option.map(live, each =>
        each.apply().pipe(
          Effect.map((applied): Applied => ({ generation: applied.generation, pendingRestart: applied.pendingRestart, failed: null })),
          Effect.catch(error => Effect.succeed<Applied>({ generation: null, pendingRestart: [], failed: { message: error.message, hint: error.hint } })),
        ),
      )
      // The environment the runtime booted with, not the caller's: `config.get` names the variables this process sees.
      const environment = yield* ConfigProvider.ConfigProvider
      // Built on first use: a boot that never touches configuration pays nothing for the registry.
      const service = yield* Effect.cached(
        Effect.gen(function* () {
          const registry = SettingsCatalog.make({ builtins: options.builtins })
          const names = registry.settings.flatMap(definition => (definition.info.env === null ? [] : [definition.info.env]))
          const values = yield* Effect.forEach(names, name => Effect.map(Config.option(Config.String(name)), value => [name, value] as const))
          const env = new Map(values.flatMap(([name, value]) => (Option.isSome(value) ? [[name, value.value] as const] : [])))
          return yield* makeConfigService({
            registry,
            store,
            project: runtime.project,
            projectActive: project =>
              trust.status(project).pipe(
                Effect.map(report => report.status === 'trusted'),
                Effect.orElseSucceed(() => false),
              ),
            env: name => env.get(name),
            secretExists: alias =>
              secrets.resolve(`secret:${alias}`).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              ),
            installedPlugins: installedFrom(handle),
            ...(Option.isSome(applyLive) ? { applyLive: applyLive.value } : {}),
          })
        }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, environment), Effect.orDie),
      )
      return [
        contribute(configSchema).impl({ name: 'registry', run: input => Effect.flatMap(service, config => config.schema(input)) }),
        contribute(configGet).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.get(input)) }),
        contribute(configSet).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.set(input)) }),
        contribute(configUnset).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.unset(input)) }),
        contribute(configDiff).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.diff(input)) }),
        contribute(configSearch).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.search(input)) }),
        contribute(configExport).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.export(input)) }),
        contribute(configImport).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.import(input)) }),
        contribute(configWrite).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.write(input)) }),
        contribute(configLocation).impl({ name: 'store', run: input => Effect.flatMap(service, config => config.location(input)) }),
        contribute(configChanges).impl({ name: 'pubsub', run: () => Stream.unwrap(Effect.map(service, config => config.changes)) }),
      ]
    }),
  })
