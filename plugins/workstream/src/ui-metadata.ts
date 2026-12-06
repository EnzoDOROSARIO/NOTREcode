import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The context column's Work card (owner follow-up 2026-12-07; t3code's and Claude's right-side cards): the workstreams,
 * phases, plans and items the thread works on, a row each with its kind, shown once the thread has one link. Data only:
 * the column draws it like every other card.
 */
export const workCard = {
  _tag: 'ContextCard',
  plugin: 'workstream',
  id: 'work',
  title: 'Work',
  icon: 'plan',
  // After where the thread runs and its changes, before the agent's own scratch plan (agent-plan's card is 400).
  rank: 350,
  query: { operation: 'workstream.thread', input: { threadId: '{threadId}' } },
  has: { field: 'nodes' },
  summary: ['{count} linked'],
  rows: { list: 'nodes', label: ['{title}'], detail: ['{kind}'] },
} satisfies UiContribution
