import { slotCatalog } from '@maocode/runtime-contracts/ui'

/**
 * The page's regions as Settings › General › Page regions shows them (r85 forms round): one entry per arrangeable region,
 * named for a person and marked with the slot whose items fill it. This is the page's declaration of its own data, kept
 * in `web.regions`' own schema (`x-regions`), so the form, the CLI and an agent read the same thing.
 *
 * A region is listed when its slot takes items a person may arrange: the status bar, the thread header's groups, the
 * composer's rows. The shell's fixed parts (the rail, the drawer, the notices) are not arrangeable and stay out.
 */
const arranged: ReadonlyArray<readonly [slot: string, title: string]> = [
  ['statusbar.items', 'Status bar'],
  ['thread.header', 'Thread top bar'],
  ['thread.header.lead', 'Thread top bar · start'],
  ['thread.header.actions', 'Thread top bar · actions'],
  ['thread.body', 'Thread body'],
  ['thread.composer', 'Composer'],
  ['thread.composer.attachments', 'Composer · attachments'],
  ['thread.composer.start', 'Composer · start'],
  ['thread.composer.end', 'Composer · end'],
  ['thread.composer.dock', 'Composer · dock'],
  ['thread.composer.meter', 'Composer · meter'],
]

/** Only the slots this build declares are listed: a slot renamed away cannot leave a region that arranges nothing. */
const known: ReadonlySet<string> = new Set(slotCatalog.map(entry => entry.name))

/**
 * The items each region's slot holds by name (`host-monitor.cpu`: `CPU`): the names are the ones the items' own plugins
 * declare (`ui.contributions`), listed here beside the region so Settings reads them without loading a plugin. An item
 * a plugin adds later reads by its id until it is named here (each plugin's `ui-metadata.ts`, the `ui.contributions`
 * answer for the slot, is where each name comes from).
 */
const names: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'statusbar.items': {
    'ai-accounts.status': 'AI accounts',
    'fork-sync.chip': 'Sync fork',
    'host-monitor.cpu': 'CPU',
    'host-monitor.disk': 'Free disk',
    'host-monitor.memory': 'Memory',
    'keep-awake.chip': 'Keeping awake',
    'maocode-update.chip': 'Update maocode',
    'server-clients.remote': 'Connected clients',
  },
  'thread.header.lead': { 'processes.ports': 'Ports' },
  'thread.header.actions': {
    'ai-accounts.route': 'Account and model',
    'host-open.picker': 'Open in editor',
    'invites.share': 'Share',
    'presence.watching': 'Watching',
    'project-scripts.menu': 'Run a script',
    'reviews.diff-stat': 'Changes',
    'workspace-jj.chip': 'Land',
  },
  'thread.body': { 'annotations.layer': 'Annotations', 'catch-up.bar': 'Catch-up' },
  'thread.composer': { 'comments.bar': 'Comment bar' },
  'thread.composer.attachments': { 'annotations.chip': 'Annotations' },
  'thread.composer.start': { 'agent-presets.picker': 'Tools for this thread' },
  'thread.composer.dock': {
    'agent-plan.pinned-step': 'Plan',
    'delegation.rows': 'Subagents',
    'goals.row': 'Goal',
    'processes.rows': 'Processes',
  },
  'thread.composer.meter': { 'usage.meter': 'Thread statistics and token usage' },
}

/** The page's regions, as `web.regions`' `x-regions`: its name, its slot and the items that slot lists by name. */
export const pageRegions: Readonly<Record<string, { readonly title: string; readonly slot: string; readonly items: Readonly<Record<string, string>> }>> =
  Object.fromEntries(arranged.filter(([slot]) => known.has(slot)).map(([slot, title]) => [slot, { title, slot, items: names[slot] ?? {} }]))
