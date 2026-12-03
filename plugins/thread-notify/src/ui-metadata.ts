import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Subscriptions panel as data (`plans/work/plugin-ui.md` §7): the palette opens it, and the shell loads its code
 * only then, from the plugin's own `./ui/subscriptions` export — nothing of the panel is in the page's entry chunk.
 *
 * `multiple: true`: two subscriptions panels are two independent picks (their own thread, their own armed row), which is
 * what a second panel of one kind means (writing plugins, rule 7).
 */
export const subscriptionsPanel = {
  _tag: 'PanelKind',
  plugin: 'thread-notify',
  id: 'subscriptions',
  title: 'Subscriptions',
  description: 'Which threads hear a thread finish.',
  icon: 'now',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/thread-notify/ui/subscriptions' },
} satisfies UiContribution
