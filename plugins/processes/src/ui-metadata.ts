import type { UiContribution } from '@maocode/runtime-contracts/ui'

export const processesPanel = {
  _tag: 'PanelKind',
  plugin: 'processes',
  id: 'processes',
  title: 'Processes',
  description: 'Dev servers and watchers this installation supervises.',
  icon: 'play',
  multiple: false,
  // The processes running now: no stream says when one stops, so the page reads it again every 30 s while visible.
  badge: { operation: 'processes.count', field: 'running' },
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

/**
 * DSH's process rows in the stack above the composer (owner round 6, r6-img4/5): one card per process the thread started
 * that still runs, with its command, how long it has run, its output and Stop. In `thread.composer.dock` right under the
 * turn's Working row (`core:live`, 100) and above the subagents (120) and the goal (200).
 */
export const processRowsItem = {
  _tag: 'SlotItem',
  plugin: 'processes',
  slot: 'thread.composer.dock',
  id: 'processes.rows',
  rank: 110,
  title: 'Processes',
  source: { _tag: 'Island', module: '@maocode/processes/ui/process-rows' },
} satisfies UiContribution
