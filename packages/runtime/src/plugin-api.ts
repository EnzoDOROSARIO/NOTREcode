import { type PluginApiChildModule, type PluginApiModule, PluginApiShimFailed, pluginApiRegistry, writePluginApiShims } from '@maocode/plugin-host'
import { Effect, Option } from 'effect'

/**
 * The modules this process can hand a plugin file. The host registers them, not this module: a module list here would put
 * every one of them in the chunk graph of every client that boots a runtime, and the thin terminal clients must not carry
 * the `effect` barrel (apps/cli/test/thin-import-graph.test.ts measures that). The list lives in `plugin-api-modules.ts`,
 * which only the host entries import: the CLI's `start.ts` and the SDK's `local.ts`.
 */
export type PluginApiModules = () => Promise<ReadonlyArray<PluginApiModule>>

/** What the host entry registers: called on first use, so a boot with no plugin files imports no module. */
let registered: PluginApiModules | undefined

export const registerPluginApiModules = (modules: PluginApiModules): void => {
  registered = modules
}

/** The module's file, when this process has one: a bundle has no file to hand a child (its plugins run in-process). */
const urlOf = (specifier: string) => Effect.try(() => import.meta.resolve(specifier)).pipe(Effect.option, Effect.map(Option.getOrUndefined))

/**
 * Makes one plugin source directory able to import the public API: registers the modules this process runs (so a shim
 * re-exports these very instances, not a second copy of Effect or the kernel) and writes the `node_modules` shims next
 * to the plugin files. Answers what an isolated child imports to register the same instances.
 *
 * Called only once a plugin file is about to load, so a boot that loads none pays nothing.
 */
export const preparePluginApiSource = (directory: string) =>
  Effect.gen(function* () {
    if (registered === undefined)
      return yield* new PluginApiShimFailed({
        directory,
        reason:
          "this host registered no plugin API modules, so a plugin file's imports cannot resolve: a host that loads plugin files in its own process calls registerPluginApiModules (apps/cli/src/start.ts and packages/sdk/src/local.ts do)",
        hint: 'Load plugin files through `mao` or the local SDK, which register the plugin API modules; an embedding host calls registerPluginApiModules first.',
      })
    const publicModules = yield* Effect.promise(registered)
    const registry = pluginApiRegistry()
    for (const module of publicModules) registry[module.specifier] = module.load
    yield* writePluginApiShims({ directory, modules: publicModules })
    const children: ReadonlyArray<PluginApiChildModule> = yield* Effect.forEach(publicModules, module =>
      Effect.map(urlOf(module.specifier), url => ({ specifier: module.specifier, url })),
    )
    return children
  })
