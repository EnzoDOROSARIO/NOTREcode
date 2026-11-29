import type { PluginEffectUi } from '@maocode/docklayout/sources'
import type { IslandModule } from '@maocode/web-plugin'

/**
 * The page's half of the plugin UI API v2 (`plans/work/effect-ui-module-v2.md`): a `Module` body that declares
 * `version: 2` draws an Effect UI component, and the page — the only side that has Effect UI — loads the namespaces it
 * draws with and hosts the island it answers with. Both halves load on first use, so a page that opens no v2 module
 * downloads neither, and Effect UI never rides the entry chunk (`test/bundle-budget.test.ts`).
 *
 * The island is hosted by `hostedIsland`, the same body a plugin's own `./ui/*` export gets: one Effect UI root per
 * panel instance, its events reaching the layout as `OpenPanel`.
 */
const hostedIslands = new Map<string, IslandModule>()

/**
 * The islands the v2 modules answered with, by entry id, as the registry loaded them: an Effect UI view that draws a
 * slot itself (`slot-items.ts`) mounts the component, where the Foldkit page mounts the hosted body.
 */
export const pluginIslands = { of: (id: string): IslandModule | undefined => hostedIslands.get(id) }

export const pluginEffectUi: PluginEffectUi = {
  load: () =>
    Promise.all([import('@effect/ui'), import('@effect/ui/html'), import('@maocode/web-plugin')]).then(([ui, html, plugin]) => ({
      ui,
      html,
      params: plugin.IslandParams,
    })),
  host: options => {
    hostedIslands.set(options.id, options.island)
    return import('../views/island-host-body.ts').then(host => host.hostedIsland({ id: options.id, panel: options.panel, island: options.island }))
  },
}
