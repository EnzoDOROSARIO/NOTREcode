/**
 * The Pools panel as data, in the shape `ui.contributions` lists. Plain data with a local interface rather than a value
 * typed by `@maocode/docklayout/contracts`, the same way `plugins/drop` does it: the kernel's `contributeEach` selects
 * `ui.contributions` by id, so a kernel without the layout plugin keeps this entry instead of closing a dependency
 * cycle through the layout package.
 *
 * `multiple: true`: two Pools panels are two independent views (their own pool, their own question about a Withdraw),
 * which is what a second panel of one kind means (writing plugins, rule 7).
 */
export interface PoolsPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own view. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The pools panel: its own `./ui/pools` export, loaded when a panel first draws it. */
export const poolsPanel = {
  _tag: 'PanelKind',
  plugin: 'pools',
  id: 'pools',
  title: 'Pools',
  icon: 'users',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/pools/ui/pools' },
} satisfies PoolsPanelKind
