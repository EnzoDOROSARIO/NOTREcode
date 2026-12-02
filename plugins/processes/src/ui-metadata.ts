import type { UiContribution } from '@maocode/runtime-contracts/ui'

export const processesPanel = {
  _tag: 'PanelKind',
  plugin: 'processes',
  id: 'processes',
  title: 'Processes',
  icon: 'play',
  multiple: false,
  source: { _tag: 'Island', module: '@maocode/processes/ui/processes' },
} satisfies UiContribution
