/**
 * The Runs panel as data, in the shape `ui.contributions` lists (`packages/docklayout/src/contracts.ts`, the
 * `PanelKind` variant of `UiContribution`): the palette, the layout and the TUI reach it without loading a view.
 *
 * Plain data here rather than a value typed by `@maocode/docklayout/contracts`, because `plugins/runs` cannot depend on
 * the layout package: the cycle would be docklayout → mcp → tools-core → inbox → runs. The kernel's `contributeEach`
 * selects `ui.contributions` by id instead (the same seam `plugins/secret-stores` uses for `installation.doctor`), so a
 * kernel without the layout plugin still loads this one. `plugins/runs/test/ui.effect.test.ts` pins the exact value, and
 * the layout decodes it with its own Schema when the page registers the entry.
 */
export interface RunsPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  /** One line the launcher and the palette draw under the title. */
  readonly description?: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own filter. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The runs list panel: its own `./ui/runs` export, loaded when a panel first draws it. */
export const runsPanel = {
  _tag: 'PanelKind',
  plugin: 'runs',
  id: 'runs',
  title: 'Runs',
  description: 'Every durable run: turns, jobs and workflows.',
  icon: 'clock',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/runs/ui/runs' },
} satisfies RunsPanelKind

/**
 * The "Running elsewhere" panel: what runs on the servers, peers, workers and shared threads this installation knows
 * (`runs.elsewhere`), with the probe behind its own Check now button. Its own `./ui/elsewhere` export, so a page that
 * never opens it never loads it.
 */
export const elsewherePanel = {
  _tag: 'PanelKind',
  plugin: 'runs',
  id: 'elsewhere',
  title: 'Running elsewhere',
  description: 'Work this installation runs on other machines.',
  icon: 'monitor',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/runs/ui/elsewhere' },
} satisfies RunsPanelKind

/**
 * The "Other agents" panel: the runs that are live right now (`runs.list { states: ['running', 'parked'] }`) beside the
 * thread a person watches, one instance per focused thread, each keeping its own. Its own `./ui/others` export, so a
 * page that never opens it never loads it.
 */
export const othersPanel = {
  _tag: 'PanelKind',
  plugin: 'runs',
  id: 'others',
  title: 'Other agents',
  description: 'Agents of other harnesses working in your projects.',
  icon: 'threads',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/runs/ui/others' },
} satisfies RunsPanelKind
