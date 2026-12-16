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

/** Every UI entry this plugin contributes: its one Landing queue panel. */
export const queueUi = contributeUi({ plugin: 'integration-queue', entries: [queuePanel] })
