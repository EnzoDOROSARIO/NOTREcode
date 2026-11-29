/**
 * The Pull request panel as data, in the shape `ui.contributions` lists. Plain data with a local interface rather than a
 * value typed by `@maocode/docklayout/contracts`, the same way `plugins/drop` and `plugins/runs` do it: the kernel's
 * `contributeEach` selects `ui.contributions` by id, so a kernel without the layout plugin keeps this entry instead of
 * closing a dependency cycle through the layout package.
 *
 * The panel is one thread's view, so its `threadId` arrives as a parameter (`IslandParams`): the shell hands it the
 * focused thread when it opens the panel from a thread, and `PluginUrl` carries the same name in the address bar
 * (`p.pull-request.threadId`), so a link to a thread's pull request survives a reload.
 *
 * `multiple: true`: two Pull request panels are two threads' views, each with its own draft, which is what a second
 * panel of one kind means (writing plugins, rule 7).
 */
export interface PullRequestPanelKind {
  readonly _tag: 'PanelKind'
  readonly plugin: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  /** `true`: two panels of this kind are useful side by side, and each keeps its own view. */
  readonly multiple?: boolean
  readonly source: { readonly _tag: 'Island'; readonly module: string }
}

/** The thread pull request panel: its own `./ui/pull-request` export, loaded when a panel first draws it. */
export const pullRequestPanel = {
  _tag: 'PanelKind',
  plugin: 'workspace-jj',
  id: 'pull-request',
  title: 'Pull request',
  icon: 'branch',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/workspace-jj/ui/pull-request' },
} satisfies PullRequestPanelKind
