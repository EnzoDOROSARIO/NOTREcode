import { findNearbyFile, type PluginApiChildModule, PluginApiShimFailed, pluginApiRegistry, writePluginApiShims } from '@notrecode/plugin-host'
import { Effect, FileSystem, Option, Path } from 'effect'
import { registeredPluginApiModules } from './plugin-api-registry.ts'

/* oxlint-disable antislop/no-export-bag -- this module is the plugin API seam: a host entry registers, a plugin file's
   shims read, and an isolated child is handed the same list. The decision is pure so a test can name it without a
   runtime, and moving `preparePluginApiSource` into a service would put the seam behind a layer every boot pays for. */

/*
 * The modules this process can hand a plugin file. The host registers them (`plugin-api-registry.ts`), not this module: a
 * module list here would put every one of them in the chunk graph of every client that boots a runtime, and the thin
 * terminal clients must not carry the `effect` barrel (apps/cli/test/thin-import-graph.test.ts measures that). The list
 * lives in `plugin-api-modules.ts`, which only the host entries import: the CLI's `start.ts` and the SDK's `local.ts`.
 */

/** The module's file, when this process has one: a bundle has no file to hand a child (its plugins run in-process). */
const urlOf = (specifier: string) => Effect.try(() => import.meta.resolve(specifier)).pipe(Effect.option, Effect.map(Option.getOrUndefined))

/**
 * The module a bundle's isolated child loads the plugin API from: `dist/isolation/plugin-api.mjs`, written by the CLI
 * build beside the bundle. A bundle inlines its modules, so it has no per-package file to name; this one file answers
 * every specifier from a map. Absent in a checkout (where the per-package files are what the child reads).
 */
const bundledApiUrl = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = yield* findNearbyFile(fs, path, 'isolation/plugin-api.mjs')

  if (file === undefined) return undefined
  return (yield* path.toFileUrl(file)).href
}).pipe(Effect.orElseSucceed((): string | undefined => undefined))

/**
 * What an isolated child registers: a build ships one file that answers every specifier, a checkout names each package's
 * own file. The build's file wins even when a partial installation resolves a few of the package files — a child given
 * only those leaves every other import of the plugin dead ("… is not provided by this notrecode process"), which made the
 * plugin read as broken and `--grant trusted` the only way past it.
 */
export const childModulesFor = (options: { readonly children: ReadonlyArray<PluginApiChildModule>; readonly bundled: string | undefined }) =>
  options.bundled === undefined ? options.children : options.children.map(child => ({ specifier: child.specifier, url: options.bundled }))

/**
 * Makes one plugin source directory able to import the public API: registers the modules this process runs (so a shim
 * re-exports these very instances, not a second copy of Effect or the kernel) and writes the `node_modules` shims next
 * to the plugin files. Answers what an isolated child imports to register the same instances.
 *
 * Called only once a plugin file is about to load, so a boot that loads none pays nothing.
 */
export const preparePluginApiSource = (directory: string) =>
  Effect.gen(function* () {
    const registered = registeredPluginApiModules()
    if (registered === undefined)
      return yield* new PluginApiShimFailed({
        directory,
        reason:
          "this host registered no plugin API modules, so a plugin file's imports cannot resolve: a host that loads plugin files in its own process calls registerPluginApiModules (apps/cli/src/start.ts and packages/sdk/src/local.ts do)",
        hint: 'Load plugin files through `notre` or the local SDK, which register the plugin API modules; an embedding host calls registerPluginApiModules first.',
      })
    // The loader a host registered imports its own module graph: a rejection here is a broken installation, and every
    // plugin file of this source still loads if it imports nothing notrecode provides.
    const publicModules = yield* Effect.tryPromise({
      try: registered,
      catch: cause =>
        new PluginApiShimFailed({
          directory,
          reason: cause instanceof Error ? cause.message : String(cause),
          hint: 'Reinstall notrecode or run notre doctor: this host could not import the plugin API modules it registers.',
        }),
    })
    const registry = pluginApiRegistry()
    for (const module of publicModules) registry[module.specifier] = module.load
    yield* writePluginApiShims({ directory, modules: publicModules })
    const children: ReadonlyArray<PluginApiChildModule> = yield* Effect.forEach(publicModules, module =>
      Effect.map(urlOf(module.specifier), url => ({ specifier: module.specifier, url })),
    )

    return childModulesFor({ children, bundled: yield* bundledApiUrl })
  })
