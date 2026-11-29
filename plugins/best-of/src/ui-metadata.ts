/**
 * The Best-of panel as data, in the shape `ui.contributions` lists. Plain data with a local interface rather than a
 * value typed by `@maocode/docklayout/contracts`, the same way `plugins/drop` does it: the kernel's `contributeEach`
 * selects `ui.contributions` by id, so a kernel without the layout plugin keeps this entry instead of closing a
 * dependency cycle through the layout package.
 *
 * `multiple: true`: two Best-of panels are two independent views (their own open batch, their own pick, their own
 * confirm), which is what a second panel of one kind means (writing plugins, rule 7).
 */
export interface BestOfPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own view. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The fan-out panel: its own `./ui/best-of` export, loaded when a panel first draws it. */
export const bestOfPanel = {
  _tag: 'PanelKind',
  plugin: 'best-of',
  id: 'best-of',
  title: 'Best of',
  icon: 'branch',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/best-of/ui/best-of' },
} satisfies BestOfPanelKind
