import type { UiContribution } from '@maocode/runtime-contracts/ui'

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

/**
 * The What's new panel (Discover G): the change notes of the plugins this installation runs, read through
 * `plugins.whatsNew`, marked read through `plugins.whatsNewAck`. It is a second kind rather than a tab of the packs panel:
 * a person opens it to read news, not to install anything, and it keeps its own presentation state (rule 7).
 */
export const whatsNewPanel = {
  _tag: 'PanelKind',
  plugin: 'plugin-manager',
  id: 'whats-new',
  title: "What's new",
  icon: 'bell',
  source: { _tag: 'Island', module: '@maocode/plugin-manager/ui/whats-new' },
} satisfies UiContribution
