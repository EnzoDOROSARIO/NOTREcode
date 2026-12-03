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

/**
 * DSH's ports at the start of the thread's top bar (owner round 5): "2 ports", the ports the thread's running processes
 * were given, each with its Open link. In `thread.header.lead` after the plan's progress (rank 200; the plan is 100).
 */
export const portsChip = {
  _tag: 'SlotItem',
  plugin: 'processes',
  slot: 'thread.header.lead',
  id: 'processes.ports',
  rank: 200,
  title: 'Ports',
  source: { _tag: 'Island', module: '@maocode/processes/ui/ports' },
} satisfies UiContribution
