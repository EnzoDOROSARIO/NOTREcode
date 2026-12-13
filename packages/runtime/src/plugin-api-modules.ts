import type { PluginApiModule } from '@notrecode/plugin-host'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * The modules a plugin file may import: the installation provides every one, as the plugin-author guide's `package.json`
 * declares (`@notrecode/kernel`, `@notrecode/mcp`, `@notrecode/runtime` and `effect` are peers) and its UI section shows
 * (`@notrecode/docklayout/contracts`, `serve-ui`). Loading stays lazy: a boot with no plugin files imports none of them.
 *
 * Only a host entry that loads plugin files in its own process imports this module (`apps/cli/src/start.ts` through
 * `registerPluginApiModules`, `packages/sdk/src/local.ts`): imported from the runtime itself, the `effect` surface below
 * would sit in every chunk graph that boots a runtime, and a thin terminal client must not carry the effect barrel.
 *
 * A plugin laid out as a package (its own repository, plans/09 "External plugins") also runs processes, reads its
 * SQL tables, opens a TLS socket, resolves workspace paths and reads secrets: the `effect` subpaths, the storage and
 * workspace helpers and the contracts below are this process's copies too, so its services resolve against the host's.
 *
 * `effect` loads `./plugin-api-effect.ts`, not `import('effect')`: a namespace import keeps the barrel module and every
 * module behind it, which cost a thin terminal client 640 KiB of its 700 KiB budget.
 */
export const pluginApiModules: ReadonlyArray<PluginApiModule> = [
  { specifier: '@notrecode/kernel', load: () => import('@notrecode/kernel') },
  { specifier: '@notrecode/mcp', load: () => loadPlugin('@notrecode/mcp') },
  { specifier: '@notrecode/mcp/contracts', load: () => import('@notrecode/mcp/contracts') },
  { specifier: '@notrecode/runtime', load: () => import('./index.ts') },
  { specifier: '@notrecode/docklayout/contracts', load: () => import('@notrecode/docklayout/contracts') },
  { specifier: '@notrecode/runtime-contracts/ui', load: () => import('@notrecode/runtime-contracts/ui') },
  { specifier: '@notrecode/docklayout/serve-ui', load: () => import('@notrecode/docklayout/serve-ui') },
  { specifier: 'effect', load: () => import('./plugin-api-effect.ts') },
  { specifier: 'effect/process', load: () => import('effect/process') },
  { specifier: 'effect/encoding', load: () => import('effect/encoding') },
  { specifier: 'effect/sql', load: () => import('effect/sql') },
  { specifier: '@effect/platform-node/NodeSocket', load: () => import('@effect/platform-node/NodeSocket') },
  { specifier: '@notrecode/storage', load: () => import('@notrecode/storage') },
  { specifier: '@notrecode/tools-core/workspace', load: () => import('@notrecode/tools-core/workspace') },
  { specifier: '@notrecode/runtime-contracts/http-streams', load: () => import('@notrecode/runtime-contracts/http-streams') },
  { specifier: '@notrecode/runtime-contracts/page-commands', load: () => import('@notrecode/runtime-contracts/page-commands') },
  { specifier: '@notrecode/runtime-contracts/redacted-string', load: () => import('@notrecode/runtime-contracts/redacted-string') },
  { specifier: '@notrecode/runtime-contracts/secrets', load: () => import('@notrecode/runtime-contracts/secrets') },
  { specifier: '@notrecode/runtime-contracts/services', load: () => import('@notrecode/runtime-contracts/services') },
]
