import type { UiContribution } from '@maocode/docklayout/contracts'

/**
 * The plan's pinned step in the thread header: "Step 2 of 5 · Fix the rounding bug · 12s", opening every step with its
 * glyph and how long it took. An island, so the page loads the chip's code from the plugin's own `./ui/plan` export and
 * the entry chunk carries none of it; the header slot is what the v1 module declared before it (plans/17 DC5).
 */
export const planStepChip = {
  _tag: 'SlotItem',
  plugin: 'agent-plan',
  slot: 'thread.header.actions',
  id: 'agent-plan.pinned-step',
  title: 'Plan',
  source: { _tag: 'Island', module: '@maocode/agent-plan/ui/plan' },
} satisfies UiContribution
