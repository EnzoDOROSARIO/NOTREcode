import { type PluginEffectUi, PluginUi } from '@maocode/docklayout/ui/sources'
import { Effect } from 'effect'
import { pluginEffectUi } from '../effect-ui/plugin-module.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { pluginIslands } from '../plugin-islands.gen.ts'
import { toasts } from '../ui/toast.ts'
import type { ShellRegistry } from './shell-layout.ts'

/**
 * The plugins' UI on the shell's Effect UI registry (`plugin-ui.ts` on the Foldkit page): what `ui.contributions` lists
 * is registered through docklayout's `ui/sources.ts`, replacing what an earlier connection registered; a v1 module draws
 * through the v1 host, loaded only for such a module. The enabled plugin ids come back too: the shell offers a plugin's
 * launcher (the backlog's Board) only while that plugin is on.
 */

const effectUi: PluginEffectUi = {
  load: pluginEffectUi.load,
  v1: () => import('../effect-ui/v1-host.ts').then(host => ({ api: host.v1Api, host: host.hostV1 })),
}

const isMask = (name: string): name is keyof typeof iconMasks => Object.hasOwn(iconMasks, name)

const isBundled = (module: string): module is keyof typeof pluginIslands => Object.hasOwn(pluginIslands, module)

/** A plugin's island module, from the page's generated loader; an island it does not bundle says how to get it. */
const islandModule = (entry: { readonly module: string }) =>
  isBundled(entry.module)
    ? pluginIslands[entry.module]().then(module => module.default)
    : Promise.reject(new Error(`Island ${entry.module} is not bundled; rebuild the web app with the plugin's UI export`))

/** The `draft` kind the shell draws while the drafts plugin is on: one tab per draft; the kind without one lists them. */
export const draftKind = 'draft'

export const makePluginContributions = (registry: ShellRegistry) => {
  let unregister: () => void = () => undefined
  let unregisterDraft: (() => void) | undefined
  const syncDraftKind = (on: boolean) => {
    if (on && unregisterDraft === undefined)
      unregisterDraft = registry.registerKind({
        id: draftKind,
        title: 'Draft',
        plugin: 'drafts',
        icon: iconMasks.plan,
        instanceKey: params => (typeof params['draftId'] === 'string' ? params['draftId'] : undefined),
      })
    if (!on && unregisterDraft !== undefined) {
      unregisterDraft()
      unregisterDraft = undefined
    }
  }
  return Effect.gen(function* () {
    const client = yield* KernelClient
    const [{ uiContributions }, { pluginsList }] = yield* Effect.promise(() =>
      Promise.all([import('@maocode/docklayout/contracts'), import('@maocode/plugin-manager/contracts')]),
    )
    const [entries, plugins] = yield* Effect.all([client.invoke(uiContributions, {}), client.invoke(pluginsList, {}).pipe(Effect.orElseSucceed(() => []))], {
      concurrency: 'unbounded',
    })
    unregister()
    unregister = PluginUi.registerContributions({
      registry,
      entries,
      builtins: {},
      island: islandModule,
      effectUi,
      invoke: client.invoke,
      invokeById: client.invokeById,
      icons: name => (isMask(name) ? iconMasks[name] : undefined),
      grants: PluginUi.grantTable(plugins),
      // `api.toast`: the thread list draws the page's one toast, from this same store.
      toast: toasts.show,
    })
    const enabled = plugins.flatMap(plugin => (plugin.status === 'enabled' ? [plugin.id] : []))
    syncDraftKind(enabled.includes('drafts'))
    return { entries: entries.length, enabled }
  })
}
