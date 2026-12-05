import type { PluginEffectUi } from '@maocode/docklayout/sources'

/**
 * The page's half of the plugin UI API (docs/guide/plugin-author.md §4b): a `Module` body draws an Effect UI
 * component with the namespaces the page loads here, on first use, so a page that opens no plugin module downloads
 * none of them (`test/bundle-budget.test.ts`).
 */
export const pluginEffectUi: PluginEffectUi = {
  load: () =>
    Promise.all([import('@effect/ui'), import('@effect/ui/html'), import('@maocode/web-plugin'), import('@maocode/web-plugin/focused-thread')]).then(
      ([ui, html, plugin, focused]) => ({ ui, html, params: plugin.IslandParams, focusedThread: focused.focusedThread }),
    ),
}
