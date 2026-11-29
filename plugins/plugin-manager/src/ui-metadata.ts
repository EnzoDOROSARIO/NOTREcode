import type { UiContribution } from '@maocode/docklayout/contracts'

/**
 * The Packs panel the plugin manager contributes (`VISION.md` line 380): browsing packs, previewing one and installing
 * it belongs to this plugin, so its kind is declared next to the plugin and its component is the island the page fetches
 * from `@maocode/plugin-manager/ui/packs` when the panel is drawn — never with the page's first load.
 */
export const packsPanel = {
  _tag: 'PanelKind',
  plugin: 'plugin-manager',
  id: 'packs',
  title: 'Packs',
  icon: 'install',
  source: { _tag: 'Island', module: '@maocode/plugin-manager/ui/packs' },
} satisfies UiContribution
