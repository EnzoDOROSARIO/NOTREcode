import { type UiContribution, contributeUi } from '@notrecode/runtime-contracts/ui'

/**
 * The one Landing queue panel as data: the palette, the layout and the TUI reach it without loading a view
 * (`ui-metadata` is the module the shell reads, `ui/landing` the island it draws). It shows the thread landing queue and
 * the fleet landing queue as one panel, with a filter for the source; `integration-queue-fleet` is an alias of it, so a
 * saved layout tab or link from the split-panel days opens the one panel. `contributeUi` is guarded by `whenLoaded`, so
 * a kernel without the layout plugin still loads the queue.
 *
 * `multiple: true`: two Landing queue panels are two independent views (their own filter, pending confirmation and
 * scroll), which is what a second panel of one kind means (writing plugins, rule 7).
 */
export const queuePanel: UiContribution = {
  _tag: 'PanelKind',
  plugin: 'integration-queue',
  id: 'integration-queue',
  title: 'Landing queue',
  description: 'Thread landings and the fleet landing queue, filtered by source.',
  icon: 'merge',
  keywords: 'fleet queue landings merge queue',
  aliases: ['integration-queue-fleet'],
  multiple: true,
  // The integrations still in flight, read again on each queue change.
  badge: { operation: 'integrations.list', input: { status: ['queued', 'running'], limit: 100 }, watch: 'integrations.watch' },
  source: { _tag: 'Island', module: '@notrecode/integration-queue/ui/landing' },
}

/**
 * The context column's Landing card (owner 2026-12-17, item 2; GitHub's merge-queue box): the thread's landing while it
 * is queued or landing, with its place in that state and how long it has been there. Gone once it settles: the
 * Changes card then says what is left to land.
 */
export const landingCard = {
  _tag: 'ContextCard',
  plugin: 'integration-queue',
  id: 'landing',
  title: 'Landing',
  icon: 'merge',
  rank: 690,
  query: { operation: 'integrations.list', input: { thread: '{threadId}', status: ['queued', 'running'] } },
  has: { field: '0' },
  summary: ['{count|plural:landing|landings} in flight'],
  rows: {
    label: ['{description}', '{base}'],
    value: ['{status}'],
    state: 'status',
    since: 'enqueuedAt',
    open: { command: 'page.panel.open', input: { kind: 'integration-queue', params: {} } },
  },
  actions: [{ id: 'queue', title: 'Landing queue', command: 'page.panel.open', input: { kind: 'integration-queue', params: {} }, quiet: true }],
} satisfies UiContribution

/** Every UI entry this plugin contributes: its one Landing queue panel and the thread's Landing card. */
export const queueUi = contributeUi({ plugin: 'integration-queue', entries: [queuePanel, landingCard] })
