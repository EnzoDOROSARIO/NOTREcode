import type { PluginEffectUi } from '@maocode/docklayout/sources'

/**
 * The page's half of the plugin UI API (`plans/work/effect-ui-module-v2.md`): a `Module` body that declares `version: 2`
 * draws an Effect UI component with the namespaces the page loads here, and one that does not is drawn by the v1 host
 * (`v1-host.ts`, the only module that holds Foldkit). Both halves load on first use, so a page that opens no plugin
 * module downloads neither (`test/bundle-budget.test.ts`).
 */
export const pluginEffectUi: PluginEffectUi = {
  load: () =>
    Promise.all([import('@effect/ui'), import('@effect/ui/html'), import('@maocode/web-plugin')]).then(([ui, html, plugin]) => ({
      ui,
      html,
      params: plugin.IslandParams,
    })),
  v1: () => import('./v1-host.ts').then(module => ({ api: module.V1Host.api, host: module.V1Host.host })),
}
