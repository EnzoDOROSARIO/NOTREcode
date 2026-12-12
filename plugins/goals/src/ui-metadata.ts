import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Goals panel as data (`plans/work/plugin-ui.md` §7, row `goals`): the palette opens it, and the shell loads its
 * code only then, from the plugin's own `./ui/goals` export — nothing of the panel is in the page's entry chunk.
 *
 * `multiple: true`: two goals panels are two independent lists (their own selection, their own open goal), which is
 * what a second panel of one kind means (writing plugins, rule 7).
 */
export const goalsPanel = {
  _tag: 'PanelKind',
  plugin: 'goals',
  id: 'goals',
  title: 'Goals',
  description: 'Long-running objectives agents keep working on.',
  icon: 'target',
  multiple: true,
  source: { _tag: 'Island', module: '@notrecode/goals/ui/goals' },
} satisfies UiContribution

/**
 * DSH's Ongoing Goal row in the stack above the composer (owner rounds 6 and 10): the thread's goal with edit, stop and
 * pause / resume. In `thread.composer.dock` under the subagents (120) and above the reminders (300).
 */
export const goalRowItem = {
  _tag: 'SlotItem',
  plugin: 'goals',
  slot: 'thread.composer.dock',
  id: 'goals.row',
  rank: 200,
  title: 'Goal',
  source: { _tag: 'Island', module: '@notrecode/goals/ui/goal-row' },
} satisfies UiContribution
