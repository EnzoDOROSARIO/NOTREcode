import { TextKit } from '@notrecode/runtime-contracts/text'
import type { TurnChild } from '../contracts.ts'

/**
 * A model as a row names it: the name without its runtime prefix (`claude-code/claude-opus-5-5` reads `claude-opus-5-5`),
 * since the provider's mark beside it already says whose it is.
 */
const shortModel = (model: string): string => model.slice(model.lastIndexOf('/') + 1)

/** How long a subagent has run, or ran: to `now` while it runs, to its end once settled. */
const elapsed = (row: Pick<TurnChild, 'startedAt' | 'finishedAt'>, now: number): string => {
  const to = row.finishedAt ?? now
  return to - row.startedAt < 1_000 ? '<1s' : TextKit.elapsed({ since: 0, now: to - row.startedAt })
}

/**
 * The tab a row opens (owner 2026-12-14): its thread, a delegation's or the one a CLI subagent is mirrored into, as any
 * other thread opens, so a second press focuses the tab already open. Null for a row with no thread of its own.
 */
const panelOf = (row: Pick<TurnChild, 'threadId'>) => (row.threadId === null ? null : { kind: 'thread', params: { threadId: row.threadId } })

export class SubagentLabels {
  static readonly shortModel = shortModel
  static readonly elapsed = elapsed
  static readonly panelOf = panelOf
}
