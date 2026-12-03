import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The two entries watchtower contributes (`plans/work/plugin-ui.md` chunk JJ3): the panel, which lists the watched
 * projects, the gaps and the changes since the last report, and the status chip, which draws only while the last scan
 * found commits the last report does not have yet. Plain data, so `ui.contributions` lists them without loading a view.
 */

/** The Watchtower panel: its own `./ui/watchtower` export, loaded when the panel first draws. */
export const watchtowerPanel = {
  _tag: 'PanelKind',
  plugin: 'watchtower',
  id: 'watchtower',
  title: 'Watchtower',
  description: 'What competing harnesses shipped lately.',
  icon: 'eye',
  // The gaps and the sources are worth reading side by side, and each instance keeps its own scroll.
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/watchtower/ui/watchtower' },
} satisfies UiContribution

/** The status-bar chip: `Watchtower · N new` while the last report is behind the last scan. */
export const watchtowerChip = {
  _tag: 'SlotItem',
  plugin: 'watchtower',
  slot: 'statusbar.items',
  id: 'watchtower.chip',
  title: 'Watchtower',
  source: { _tag: 'Island', module: '@maocode/watchtower/ui/chip' },
} satisfies UiContribution
