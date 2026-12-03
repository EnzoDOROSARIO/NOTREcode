import { type UiContribution, contributeUi } from '@maocode/runtime-contracts/ui'

/**
 * The Landing queue panel as data: the palette, the layout and the TUI reach it without loading a view (`ui-metadata`
 * is the module the shell reads, `ui/queue` the island it draws). `contributeUi` is guarded by `whenLoaded`, so a kernel
 * without the layout plugin still loads the queue.
 *
 * `multiple: true`: two Landing queue panels are two independent views (their own pending confirmation, their own
 * scroll), which is what a second panel of one kind means (writing plugins, rule 7).
 */
const queuePanel: UiContribution = {
  _tag: 'PanelKind',
  plugin: 'integration-queue',
  id: 'integration-queue',
  title: 'Landing queue',
  description: 'Thread workspaces waiting to land, by target branch.',
  icon: 'branch',
  multiple: true,
  // The integrations still in flight, read again on each queue change.
  badge: { operation: 'integrations.list', input: { status: ['queued', 'running'], limit: 100 }, watch: 'integrations.watch' },
  source: { _tag: 'Island', module: '@maocode/integration-queue/ui/queue' },
}

/** Every UI entry this plugin contributes: one panel kind, drawn by its own `./ui/queue` island. */
export const queueUi = contributeUi({ plugin: 'integration-queue', entries: [queuePanel] })
