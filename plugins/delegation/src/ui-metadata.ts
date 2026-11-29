/**
 * The Subagents panel as data, in the shape `ui.contributions` lists (`packages/docklayout/src/contracts.ts`, the
 * `PanelKind` variant of `UiContribution`): the palette, the layout and the TUI reach it without loading a view.
 *
 * Plain data here rather than a value typed by `@maocode/docklayout/contracts`, because `plugins/delegation` cannot
 * depend on the layout package: the cycle would be docklayout → mcp → tools-core → inbox → runs → … and back. The
 * kernel's `contributeEach` selects `ui.contributions` by id instead, so a kernel without the layout plugin still loads
 * this one. `plugins/delegation/test/ui.effect.test.ts` pins the exact value, and the layout decodes it with its own
 * Schema when the page registers the entry.
 *
 * `multiple: true`: two Subagents panels are two independent views, one per coordinator thread (`threadId`), which is
 * what a second panel of one kind means (writing plugins, rule 7).
 */
export interface SubagentsPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own thread. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The one thread's children: its own `./ui/children` export, loaded when a panel first draws it. */
export const subagentsPanel = {
  _tag: 'PanelKind',
  plugin: 'delegation',
  id: 'subagents',
  title: 'Subagents',
  icon: 'users',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/delegation/ui/children' },
} satisfies SubagentsPanelKind
