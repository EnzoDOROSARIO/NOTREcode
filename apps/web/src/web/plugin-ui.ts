import type { IslandModule } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { pluginEffectUi } from './effect-ui/plugin-module.ts'
import { icon, iconByName } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { registry } from './layout.ts'
import { pluginIslands } from './plugin-islands.gen.ts'
import { toasts } from './ui/toast.ts'

/** A plugin island's body: the host decodes the URL parameters the island declares (`hostedIsland`). */
export const pluginIslandBody = async (options: {
  readonly entry: { readonly id: string; readonly module: string; readonly panel: boolean }
  readonly loaders: Readonly<Record<string, () => Promise<{ readonly default: IslandModule }>>>
}) => {
  const specifier = options.entry.module
  const load = Object.hasOwn(options.loaders, specifier) ? options.loaders[specifier] : undefined
  if (load === undefined) throw new Error(`Island ${specifier} is not bundled; rebuild the web app with the plugin's UI export`)
  const [island, host] = await Promise.all([load(), import('./views/island-host-body.ts')])
  return host.hostedIsland({ id: options.entry.id, panel: options.entry.panel, island: island.default })
}

let unregister: () => void = () => undefined
let unregisterDraft: (() => void) | undefined

/**
 * The shared-draft editor (`views/draft-body.ts`, hosted and lazy) while the drafts plugin is on: open, edit and follow
 * one draft live. One tab per draft; the kind without a draft lists them and starts one.
 */
const syncDraftKind = (on: boolean) => {
  if (on && unregisterDraft === undefined)
    unregisterDraft = registry.registerKind({
      id: 'draft',
      title: 'Draft',
      plugin: 'drafts',
      icon: h => icon('plan', h, 'sm'),
      instanceKey: params => (typeof params['draftId'] === 'string' ? params['draftId'] : undefined),
      body: () => import('./views/draft-body.ts').then(chunk => chunk.body),
    })
  if (!on && unregisterDraft !== undefined) {
    unregisterDraft()
    unregisterDraft = undefined
  }
}

/**
 * Registers the panel kinds and slot items plugins declare (`ui.contributions`) on the shell's registry, replacing
 * what an earlier connection registered (a plugin may have been disabled meanwhile). A frame may call the operations
 * its plugin serves or declares it calls (`plugins.list` → `exposes` and `calls`); the kernel still checks every call as
 * for any client. The contract modules load here, after the first paint, not with the page. The enabled plugin ids come
 * back too: the shell offers a plugin's launcher (the backlog's Board) only while that plugin is on.
 */
export const loadPluginUi = Effect.gen(function* () {
  const client = yield* KernelClient
  const [{ uiContributions }, { pluginsList }, { PluginUi }] = yield* Effect.promise(() =>
    Promise.all([import('@maocode/docklayout/contracts'), import('@maocode/plugin-manager/contracts'), import('@maocode/docklayout/sources')]),
  )
  const [entries, plugins] = yield* Effect.all([client.invoke(uiContributions, {}), client.invoke(pluginsList, {}).pipe(Effect.orElseSucceed(() => []))], {
    concurrency: 'unbounded',
  })
  unregister()
  unregister = PluginUi.registerContributions({
    registry,
    entries,
    builtins: {},
    island: entry => pluginIslandBody({ entry, loaders: pluginIslands }),
    effectUi: pluginEffectUi,
    invoke: client.invoke,
    invokeById: client.invokeById,
    icons: iconByName,
    grants: PluginUi.grantTable(plugins),
    // `api.toast`: the thread list draws the page's one toast, from this same store.
    toast: toasts.show,
  })
  const enabled = plugins.flatMap(plugin => (plugin.status === 'enabled' ? [plugin.id] : []))
  syncDraftKind(enabled.includes('drafts'))
  return { entries: entries.length, enabled }
})
