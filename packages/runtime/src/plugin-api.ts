import { type PluginApiChildModule, type PluginApiModule, pluginApiRegistry, writePluginApiShims } from '@maocode/plugin-host'
import { Effect, Option } from 'effect'

/**
 * The modules a plugin file may import: the installation provides every one, as the plugin-author guide's `package.json`
 * declares (`@maocode/kernel`, `@maocode/mcp`, `@maocode/runtime` and `effect` are peers) and its UI section shows
 * (`@maocode/docklayout/contracts`, `serve-ui`). Loading stays lazy: a boot with no plugin files imports none of them.
 */
const publicModules: ReadonlyArray<PluginApiModule> = [
  { specifier: '@maocode/kernel', load: () => import('@maocode/kernel') },
  { specifier: '@maocode/mcp', load: () => import('@maocode/mcp') },
  { specifier: '@maocode/mcp/contracts', load: () => import('@maocode/mcp/contracts') },
  { specifier: '@maocode/runtime', load: () => import('./index.ts') },
  { specifier: '@maocode/docklayout/contracts', load: () => import('@maocode/docklayout/contracts') },
  { specifier: '@maocode/docklayout/serve-ui', load: () => import('@maocode/docklayout/serve-ui') },
  { specifier: 'effect', load: () => import('effect') },
]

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
    const registry = pluginApiRegistry()
    for (const module of publicModules) registry[module.specifier] = module.load
    yield* writePluginApiShims({ directory, modules: publicModules })
    const children: ReadonlyArray<PluginApiChildModule> = yield* Effect.forEach(publicModules, module =>
      Effect.map(urlOf(module.specifier), url => ({ specifier: module.specifier, url })),
    )
    return children
  })
