import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The check results card under a `checks.run` tool row: the receipt's summary, one row per check, the check that failed
 * open with its per-file results, diffs, excerpts and trimmed output, the one command that runs a failed check again,
 * Run again behind a confirm, and Ask to fix. An island, so the page loads the card's code from the plugin's own
 * `./ui/results-card` export and the entry chunk carries none of it; the slot is what the v1 module `ui/results-card.js`
 * filled before it (`plans/17`, the plugin UI ports).
 */
export const checksResultsCard = {
  _tag: 'SlotItem',
  plugin: 'project-checks',
  slot: 'timeline.card:checks.run',
  id: 'project-checks.results-card',
  title: 'Check results',
  source: { _tag: 'Island', module: '@notrecode/project-checks/ui/results-card' },
} satisfies UiContribution

/**
 * The context column's Checks card (owner round 39, GitHub's checks box on a pull request): the newest receipt's summary
 * and one mark per check. It needs the person when that receipt failed, and says when a run arrived after the viewer
 * last read the thread.
 */
export const checksCard = {
  _tag: 'ContextCard',
  plugin: 'project-checks',
  id: 'checks',
  title: 'Checks',
  icon: 'check',
  rank: 500,
  query: { operation: 'checks.done', input: { threadId: '{threadId}' } },
  has: { field: 'run' },
  needs: { field: 'run.status', equals: 'failed', reason: ['Checks failed: {run.summary}'] },
  summary: ['{run.summary}'],
  delta: { at: 'run.startedAt', label: ['New run'] },
  facts: [{ label: 'Verdict', value: ['{reason}'] }],
  rows: { list: 'run.results', label: ['{label}'], state: 'status' },
} satisfies UiContribution
