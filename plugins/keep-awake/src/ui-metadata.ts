import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** The status-bar chip: "Keeping awake · N" while a hold is active, nothing while the machine is idle. */
export const keepAwakeChip = {
  _tag: 'SlotItem',
  plugin: 'keep-awake',
  slot: 'statusbar.items',
  id: 'keep-awake.chip',
  title: 'Keeping awake',
  source: { _tag: 'Island', module: '@maocode/keep-awake/ui/chip' },
} satisfies UiContribution
