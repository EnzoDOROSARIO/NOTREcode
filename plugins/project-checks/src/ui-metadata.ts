import type { UiContribution } from '@maocode/runtime-contracts/ui'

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
  source: { _tag: 'Island', module: '@maocode/project-checks/ui/results-card' },
} satisfies UiContribution
