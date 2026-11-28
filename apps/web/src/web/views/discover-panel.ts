import type { DiscoverEntry } from '@maocode/discover-ui/catalog'
import type { GuidedStep } from '@maocode/discover-ui/view'
import type { OnboardingStepStatus, PluginSummary } from '@maocode/plugin-manager/contracts'

/**
 * What the in-app Discover panel shows of one plugin, derived from the two sources it reads: the installation's own
 * `plugins.list` (what is loaded, its status, what it is missing) and the shared catalog projection (A/D: prose, use
 * cases, features, evidence). A plugin is `available` when the catalog knows it and this installation does not load it,
 * and `unknown` when it is loaded here and the catalog has no page for it — the two states are said out loud, never
 * filled with a guess.
 */

/** How a row reads: the plugin switch's status, or the catalog's word for a plugin this installation does not have. */
type DiscoverState = 'enabled' | 'disabled' | 'failed' | 'pending' | 'available' | 'unknown'

/** One row of the panel: a plugin, from either source, with what each says about it. */
export interface DiscoverRow {
  readonly id: string
  /** What the row is called: the catalog's own line, else the plugin's short name, so a row stays one line. */
  readonly title: string
  readonly state: DiscoverState
  /** The catalog's page, when the projection this build carries has one. */
  readonly entry: DiscoverEntry | undefined
  /** The installation's own summary, when it loads this plugin at all. */
  readonly summary: PluginSummary | undefined
}

/** The row's state from the switch status `plugins.list` reports; a plugin it does not report is not installed here. */
const stateOf = (summary: PluginSummary): DiscoverState => {
  switch (summary.status) {
    case 'enabled':
      return 'enabled'
    case 'settings-only':
    case 'disabled':
      return 'disabled'
    case 'failed':
      return 'failed'
    case 'pending':
      return 'pending'
  }
}

/**
 * Every row, in catalog order with the installation's own rows after it: the projection is the curated order a reader
 * expects, and a plugin loaded here without a page is appended rather than hidden. A build that carries no catalog at
 * all has nothing to be unknown to, so its rows are the installation's own, in its own order.
 */
const rows = (options: {
  readonly entries: ReadonlyArray<DiscoverEntry>
  readonly plugins: ReadonlyArray<PluginSummary>
  /** Whether the page carried a catalog: without one, no plugin is unknown to it. */
  readonly cataloged: boolean
}): ReadonlyArray<DiscoverRow> => {
  if (!options.cataloged) {
    return options.plugins.map((summary): DiscoverRow => ({ id: summary.id, title: summary.name, state: stateOf(summary), entry: undefined, summary }))
  }
  const summaries = new Map(options.plugins.map(plugin => [plugin.id, plugin]))
  const documented = options.entries.map((entry): DiscoverRow => {
    const summary = summaries.get(entry.id)
    return {
      id: entry.id,
      title: entry.pitch ?? entry.description ?? summary?.name ?? entry.id,
      state: summary === undefined ? 'available' : stateOf(summary),
      entry,
      summary,
    }
  })
  const known = new Set(options.entries.map(entry => entry.id))
  const undocumented = options.plugins
    .filter(plugin => !known.has(plugin.id))
    .map((summary): DiscoverRow => ({ id: summary.id, title: summary.name, state: 'unknown', entry: undefined, summary }))
  return [...documented, ...undocumented]
}

/** What a row is called when the catalog has no page for it: the installation's own word, or the id. */
const labelOf = (row: DiscoverRow): string => {
  switch (row.state) {
    case 'available':
      return 'not in this installation'
    case 'unknown':
      return 'not in this catalog'
    case 'enabled':
      return 'on'
    case 'disabled':
      return 'off'
    case 'failed':
      return 'failed'
    case 'pending':
      return 'loading'
  }
}

/**
 * The plugin's own setup steps as the shared guided list draws them: a done step is done, the first step left to do is
 * where the reader is, a skipped step never asks again (so it reads done), and a step this machine cannot check reads as
 * still ahead because the reader can still do it by hand.
 */
const guidedStepsOf = (steps: ReadonlyArray<OnboardingStepStatus>): ReadonlyArray<GuidedStep> => {
  const open = steps.find(step => step.status === 'todo')
  return steps.map(step => ({
    id: step.id,
    title: step.title,
    detail: step.command === null ? step.hint : `${step.hint} (${step.command})`,
    state: step.status === 'done' || step.status === 'skipped' ? 'done' : step === open ? 'current' : 'todo',
  }))
}

/** The steps one plugin declares, from the report `onboarding.status` answers for the whole installation. */
const stepsOf = (steps: ReadonlyArray<OnboardingStepStatus>, plugin: string): ReadonlyArray<OnboardingStepStatus> =>
  steps.filter(step => step.plugin === plugin)

/** The panel's pure model, as one namespace: the rows two sources make, what each row is called, its setup steps. */
export class DiscoverRows {
  static readonly of = rows
  static readonly label = labelOf
  static readonly guidedSteps = guidedStepsOf
  static readonly stepsOf = stepsOf
}
