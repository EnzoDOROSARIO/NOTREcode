import { encodedOperation } from '@maocode/transport/client'
import { Effect } from 'effect'
import { pageDialogs } from '@maocode/web-plugin/dialog'
import { pluginEffectUi } from '../effect-ui/plugin-module.ts'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'
import { toasts } from '@maocode/web-plugin/toast'
import type { ShellRegistry } from './shell-layout.ts'

/**
 * The plugins' UI on the shell's registry: what `ui.contributions` lists is registered through docklayout's `sources`,
 * replacing what an earlier connection registered; a plugin's launchers (the backlog's Board) are its own command items
 * here, so a plugin that is off draws none. The enabled plugin ids come back too, for the palette's plugin views.
 */

/**
 * The generated specifier table (`web/plugin-islands.gen.ts`) is a chunk of its own, fetched with the first plugin island
 * a page opens, the shape `effect-ui/island-loaders.ts` gives the built-in ones: the page keeps each contribution's id,
 * label, icon and place, and none of the twenty-odd `import()`s a build generates.
 */
const pluginIslandLoaders = () => import('../plugin-islands.gen.ts').then(module => module.pluginIslands)

/** The `draft` kind the shell draws while the drafts plugin is on: one tab per draft; the kind without one lists them. */
export const draftKind = 'draft'

/** What a generation says about its plugins: an entry of a plugin whose version moved is registered again. */
interface PluginVersions {
  readonly plugins: ReadonlyArray<{ readonly id: string; readonly version: string }>
}

export const makePluginContributions = (registry: ShellRegistry) => {
  let unregisterDraft: (() => void) | undefined
  const syncDraftKind = (on: boolean) => {
    if (on && unregisterDraft === undefined)
      unregisterDraft = registry.registerKind({
        id: draftKind,
        title: 'Draft',
        plugin: 'drafts',
        icon: iconMasks.plan,
        params: ['draftId'],
      })
    if (!on && unregisterDraft !== undefined) {
      unregisterDraft()
      unregisterDraft = undefined
    }
  }
  return (generation: PluginVersions) =>
    Effect.gen(function* () {
      const client = yield* KernelClient
      const [{ uiContributions }, { pluginsList }, { PluginUi }] = yield* Effect.promise(() =>
        Promise.all([import('@maocode/runtime-contracts/ui'), import('@maocode/plugin-manager/contracts'), import('@maocode/docklayout/sources')]),
      )
      const [entries, plugins] = yield* Effect.all([client.invoke(uiContributions, {}), client.invoke(pluginsList, {}).pipe(Effect.orElseSucceed(() => []))], {
        concurrency: 'unbounded',
      })
      PluginUi.syncContributions({
        registry,
        versions: generation.plugins,
        entries,
        builtins: {},
        // The specifier lookup and the not-exposed wrapper load with the first island opened, not with the page.
        island: entry => pluginIslandLoaders().then(loaders => import('./plugin-island.ts').then(module => module.pluginIsland({ entry, loaders, registry }))),
        effectUi: pluginEffectUi,
        invoke: client.invoke,
        invokeById: client.invokeById,
        // `api.stream`: the page's one stream channel, by id (a module holds no contract), resumed and shared like the shell's.
        streamById: (operation, input) => client.stream(encodedOperation(operation, 'subscription'), input),
        icons: name => (isMask(name) ? iconMasks[name] : undefined),
        grants: PluginUi.grantTable(plugins),
        // `api.toast`: the thread list draws the page's one toast, from this same store.
        toast: toasts.show,
        // `api.dialog` and a frame's `mao.ask`: the page's one dialog, in the asking plugin's name.
        dialogs: pageDialogs,
      })
      const enabled = plugins.flatMap(plugin => (plugin.status === 'enabled' ? [plugin.id] : []))
      syncDraftKind(enabled.includes('drafts'))
      return { entries: entries.length, enabled }
    })
}
