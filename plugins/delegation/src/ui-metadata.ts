import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Subagents panel as data, in the shape `ui.contributions` lists (the `PanelKind` variant of `UiContribution`): the
 * palette, the layout and the TUI reach it without loading a view. Typed by the layout's own contract (`satisfies`, a
 * type-only import), so a field the contract gains or renames is a type error here instead of a panel that silently draws
 * nothing; `plugins/delegation/test/ui.effect.test.ts` pins the exact value.
 *
 * `multiple: true`: two Subagents panels are two independent views, one per coordinator thread (`threadId`), which is
 * what a second panel of one kind means (writing plugins, rule 7).
 */

/** The one thread's children: its own `./ui/children` export, loaded when a panel first draws it. */
export const subagentsPanel = {
  _tag: 'PanelKind',
  plugin: 'delegation',
  id: 'subagents',
  title: 'Subagents',
  icon: 'users',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/delegation/ui/children' },
} satisfies UiContribution
