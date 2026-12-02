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
  before: ['core:goal'],
  title: 'Plan',
  source: { _tag: 'Island', module: '@maocode/agent-plan/ui/plan' },
} satisfies UiContribution
