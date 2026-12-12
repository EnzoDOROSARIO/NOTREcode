import type { PluginEffectUi } from '@notrecode/docklayout/sources'
import { loadPluginModuleEffectUi } from '@notrecode/web-plugin/module'

/**
 * The page's half of the plugin UI API (docs/guide/plugin-author.md §4b): a `Module` body draws an Effect UI
 * component with the namespaces the page loads here, on first use, so a page that opens no plugin module downloads
 * none of them (`test/bundle-budget.test.ts`).
 */
export const pluginEffectUi: PluginEffectUi = { load: loadPluginModuleEffectUi }
