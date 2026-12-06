import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The plan's pinned step in the composer's dock (DSH's todo panel, first in the stack above the card): "Step 2 of 5 ·
 * Fix the rounding bug · 12s", opening every step with its glyph and how long it took. An island, so the page loads the
 * chip's code from the plugin's own `./ui/plan` export and the entry chunk carries none of it.
 */
export const planStepChip = {
  _tag: 'SlotItem',
  plugin: 'agent-plan',
  slot: 'thread.composer.dock',
  id: 'agent-plan.pinned-step',
  before: ['goals.row'],
  title: 'Plan',
  source: { _tag: 'Island', module: '@maocode/agent-plan/ui/plan' },
} satisfies UiContribution

/**
 * DSH's plan progress at the start of the thread's top bar (owner round 5): "3/7 done ⌄", opening the steps. First in
 * `thread.header.lead`, before the ports a thread's processes listen on.
 */
export const planProgressChip = {
  _tag: 'SlotItem',
  plugin: 'agent-plan',
  slot: 'thread.header.lead',
  id: 'agent-plan.progress',
  // The bar's start group is ordered by rank, so neither plugin names the other: plan 100, ports 200.
  rank: 100,
  title: 'Plan progress',
  source: { _tag: 'Island', module: '@maocode/agent-plan/ui/plan-progress' },
} satisfies UiContribution

/**
 * The context column's Plan card (owner round 39; the round 38 header decision moves the plan step out of the header):
 * "Step 2 of 5" and every step with its mark, shown while a step is still to do. Steps done since the viewer last read
 * the thread are counted beside the title.
 */
export const planCard = {
  _tag: 'ContextCard',
  plugin: 'agent-plan',
  id: 'plan',
  title: 'Plan',
  icon: 'plan',
  rank: 400,
  query: { operation: 'todos.get', input: { threadId: '{threadId}' } },
  has: { field: 'current' },
  summary: ['{label}'],
  delta: { list: 'steps', at: 'completedAt', label: ['{count} done since you looked'] },
  rows: { list: 'steps', label: ['{content}'], state: 'status' },
} satisfies UiContribution
