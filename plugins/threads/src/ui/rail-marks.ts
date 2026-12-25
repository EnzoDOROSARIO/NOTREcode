import { TurnScope } from './turn-scope.ts'
import type { TurnSummary } from '../contracts.ts'
import { LongWork } from './long-work.ts'
import { type RailGroup, RailTurns } from './rail-buckets.ts'
import { turnKind } from './turn-kind.ts'

/** A mark, as the rail draws it. */
export interface RailMark {
  /** The oldest turn of the mark, as a row id (`msg-<id>`, scoped to its panel): what a press lands on. */
  readonly elementId: string
  /** The same turn as `messages.list` names it: what the panel reads around when the page does not hold it. */
  readonly messageId: string
  readonly seq: number
  /** The mark's own identity and the day it starts on (`2026-12-22`). */
  readonly key: string
  readonly day: string
  /** The oldest turn's time (ms since the epoch), and the newest one's. */
  readonly at: number
  readonly to: number
  /** How many turns the mark holds: `1` while the thread fits the rail. */
  readonly turns: number
  readonly title: string
  readonly preview: string
  /** What the turn did (`turnKind`); after a long night, `Agent worked 10 hours`. */
  readonly kind: string
  readonly changed: boolean
  readonly failed: boolean
  readonly question: boolean
  /**
   * The longest stretch an agent worked on its own in the mark, when one went on for long: what it did and its last words.
   * `own` when it followed the turn the card is about, which the mark's kind then names too.
   */
  readonly work: { readonly own: boolean; readonly said: string; readonly hours: string; readonly counts: string; readonly last: string } | null
}

/** What a rail drew its marks from: the seqs of its first and last turn, and the slot that groups them (`RailTurns.slotOf`). */
export interface RailSpan {
  readonly from: number
  readonly to: number
  readonly slot: number
}

/** The rail as it is drawn: its marks, and what they were made from (null while there are none). */
interface DrawnRail {
  readonly marks: ReadonlyArray<RailMark>
  readonly span: RailSpan | null
}

/** The turns a scope keeps: a question, a failure, an edit, every turn, or a person's messages only. */
const matches = (turn: TurnSummary, scope: TurnScope) => {
  switch (scope) {
    case 'all':
    case 'users':
      return true
    case 'questions':
      return turn.question
    case 'errors':
      return turn.failed
    case 'edits':
      return turn.state === 'edited'
  }
}

/** What a mark says of its long work, and the kind of its first turn: hours of work are more than one tool call that failed. */
const workOf = ({ first, worked }: RailGroup, runFailed: boolean): Pick<RailMark, 'kind' | 'work'> => {
  const own = turnKind(first)
  const work = worked === null ? null : LongWork.of(worked)
  if (worked === null || work === null) return { kind: own, work: null }
  const time = LongWork.worked(work.until - worked.at)
  const detail = { hours: LongWork.hours({ from: worked.at, to: work.until }), counts: LongWork.counts(work), last: work.last }
  if (worked.id !== first.id) return { kind: own, work: { own: false, said: `Then the agent worked ${time}`, ...detail } }
  const said = runFailed ? `Error after ${time}` : `Agent worked ${time}`
  return { kind: said, work: { own: true, said, ...detail } }
}

/**
 * What the rail draws: the turns a scope keeps, grouped by time, and the turn's own row and message so a press can land on
 * it. `failedLatest` marks the newest turn when the run that answered it failed (`model.runControl`), which the turns read
 * cannot know. `rowSuffix` is what the panel adds to its rows' ids (`scopedId`).
 *
 * With `held`, the span a rail already drew, the marks are made from those turns in that slot alone: turns that arrive
 * before or after them change no mark.
 */
export const railOf = (input: {
  readonly turns: ReadonlyArray<TurnSummary>
  readonly scope: TurnScope
  readonly failedLatest: boolean
  readonly rowSuffix: string
  readonly held: RailSpan | null
}): DrawnRail => {
  const { held } = input
  const kept = input.turns.filter(turn => matches(turn, input.scope))
  const last = kept.at(-1)
  const known = input.failedLatest && last !== undefined ? [...kept.slice(0, -1), { ...last, failed: true }] : kept
  const turns = held === null ? known : known.filter(turn => turn.seq >= held.from && turn.seq <= held.to)
  const slot = held?.slot ?? RailTurns.slotOf(turns)
  const marks = RailTurns.groupsOf(turns, { slot }).map(group => ({
    elementId: `msg-${group.first.id}${input.rowSuffix}`,
    messageId: group.first.id,
    seq: group.first.seq,
    key: group.key,
    day: group.day,
    at: group.first.at,
    to: group.to,
    turns: group.turns,
    title: group.first.label,
    preview: group.first.preview,
    ...workOf(group, input.failedLatest && group.first.id === last?.id),
    changed: group.changed,
    failed: group.failed,
    question: group.first.question,
  }))
  const from = turns[0]?.seq
  const to = turns.at(-1)?.seq
  return { marks, span: held ?? (from === undefined || to === undefined ? null : { from, to, slot }) }
}

/** The turns each scope keeps, for the filter's counts: the whole thread's, not the loaded page's. */
export const railCountsOf = (turns: ReadonlyArray<TurnSummary>): ReadonlyArray<{ readonly scope: TurnScope; readonly count: number }> =>
  TurnScope.literals.map(scope => ({ scope, count: turns.filter(turn => matches(turn, scope)).length }))
