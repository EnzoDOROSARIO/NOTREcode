/**
 * The Problems panel as data, in the shape `ui.contributions` lists. Typed by `@maocode/docklayout/contracts`, the same
 * way `plugins/goals` does it: `contributeUi` guards the declaration with `whenLoaded`, so a kernel without the layout
 * plugin still loads code-intel.
 *
 * `multiple: true`: two Problems panels are two views of their own — each keeps its own thread, its own file groups and
 * its own Refresh (writing plugins, rule 7).
 */
import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The diagnostics panel: what `code.diagnostics` finds in the files a thread changed. The code loads only when a panel
 * first draws it, from this package's `./ui/problems` export, so a page that never opens it pays nothing for it.
 */
export const problemsPanel = {
  _tag: 'PanelKind',
  plugin: 'code-intel',
  id: 'problems',
  title: 'Problems',
  description: 'Type and lint problems of the open project.',
  icon: 'alert',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/code-intel/ui/problems' },
} satisfies UiContribution
