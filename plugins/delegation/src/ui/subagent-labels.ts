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
 * The panel a row opens on its own (owner 2026-12-13): a delegation's thread, else the CLI subagent's own transcript tab,
 * keyed by its thread, turn and call so a second press focuses the tab already open. Null when the row is too old to
 * name its turn.
 */
const panelOf = (row: Pick<TurnChild, 'id' | 'threadId' | 'turnRunId'>, parentThreadId: string) => {
  if (row.threadId !== null) return { kind: 'thread', params: { threadId: row.threadId } }
  if (row.turnRunId === undefined) return null
  return { kind: 'delegation.subagent', params: { threadId: parentThreadId, runId: row.turnRunId, callId: row.id } }
}

export class SubagentLabels {
  static readonly shortModel = shortModel
  static readonly elapsed = elapsed
  static readonly panelOf = panelOf
}
