/**
 * The Drop panel as data, in the shape `ui.contributions` lists. Plain data with a local interface rather than a value
 * typed by `@maocode/docklayout/contracts`, the same way `plugins/runs` does it: the kernel's `contributeEach` selects
 * `ui.contributions` by id, so a kernel without the layout plugin keeps this entry instead of closing a dependency
 * cycle through the layout package.
 *
 * `multiple: true`: two Drop panels are two independent views (their own box, their own open drop, their own revealed
 * secret), which is what a second panel of one kind means (writing plugins, rule 7).
 */
export interface DropsPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own view. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The drop inbox panel: its own `./ui/drop` export, loaded when a panel first draws it. */
export const dropsPanel = {
  _tag: 'PanelKind',
  plugin: 'drop',
  id: 'drop',
  title: 'Drops',
  icon: 'send',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/drop/ui/drop' },
} satisfies DropsPanelKind
