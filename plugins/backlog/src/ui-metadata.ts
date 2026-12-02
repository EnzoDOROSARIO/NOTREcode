import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Ready work panel: what an agent can start now, and why every other item waits. An island, so the page loads the
 * panel's code from the plugin's own `./ui/ready` export and the entry chunk carries none of it; the panel kind is the
 * one the v1 frame declared before it (`ui/ready.html`, plans/17 DC5).
 *
 * `multiple: false`: a second Ready work panel would answer the same question with the same read, so opening it again
 * focuses the one that is open.
 */
export const readyPanel = {
  _tag: 'PanelKind',
  plugin: 'backlog',
  id: 'backlog.ready',
  title: 'Ready work',
  icon: 'list-checks',
  multiple: false,
  source: { _tag: 'Island', module: '@maocode/backlog/ui/ready' },
} satisfies UiContribution
