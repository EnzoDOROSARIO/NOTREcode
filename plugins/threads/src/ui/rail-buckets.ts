import type { TurnSummary } from '../contracts.ts'
import { LongWork } from './long-work.ts'

/**
 * The rail's marks are time groups, not one mark per turn (owner, 2026-12-22: a thread of hundreds of turns drew a column
 * of ticks nobody could aim at, and "i cant rly jump from 12h to 1h du matin easily"). A thread the rail carries whole
 * keeps a mark per turn; a longer one groups its turns by the finest time slot that still fits `RailTurns.marks` — as fine
 * as five minutes on a thread of a few dozen turns, as coarse as a year on one that spans years.
 *
 * What this took: Google Photos' and iOS Photos' scrubbers, which choose the label's granularity from the distance covered
 * and never draw more ticks than the strip carries; Slack's date-grouped jump list is the same idea one level up. GitHub's
 * file minimap and VS Code's overview ruler keep one mark per mark and let them collide when they are dense, which is what
 * made this rail unusable.
 */

/** A mark in the rail: one time group of turns, and the turn a press lands on. */
export interface RailGroup {
  readonly key: string
  /** The reader's own day the group starts on (`2026-12-22`): the day the rail names where it changes. */
  readonly day: string
  /** The oldest turn of the group: what a press jumps to. */
  readonly first: TurnSummary
  /** How many turns the group holds. */
  readonly turns: number
  /** The last turn's time (ms since the epoch), for a group's range (`13:00–13:25`). */
  readonly to: number
  /** Some turn of the group edited files: the mark is darker, as a changed turn always was. */
  readonly changed: boolean
  readonly failed: boolean
  /** The turn of the group whose agent worked longest on its own, when that was half an hour or more (`LongWork.of`). */
  readonly worked: TurnSummary | null
}

/** The one of the two whose agent worked longer; null while neither went on for long. */
const longer = (held: TurnSummary | null, turn: TurnSummary): TurnSummary | null => {
  const work = LongWork.of(turn)
  if (work === null) return held
  return held === null || work.until - turn.at > (held.work?.until ?? held.at) - held.at ? turn : held
}

const minute = 60_000
const hour = 60 * minute

/** The slots a group may fall in, finest first: five minutes up to a year. */
const slots: ReadonlyArray<number> = [
  5 * minute,
  15 * minute,
  30 * minute,
  hour,
  3 * hour,
  6 * hour,
  12 * hour,
  24 * hour,
  7 * 24 * hour,
  30 * 24 * hour,
  365 * 24 * hour,
]

/** The coarsest slot there is, for a thread longer than the ladder reads. */
const coarsest = 365 * 24 * hour

/** How many marks a slot size draws over these turns: a turn joins the slot its time falls in. */
const marksIn = (turns: ReadonlyArray<TurnSummary>, size: number): number => {
  let marks = 0
  let slot = Number.NaN
  for (const turn of turns) {
    const next = Math.floor(turn.at / size)
    if (next === slot) continue
    slot = next
    marks += 1
  }
  return marks
}

/** The finest slot that keeps these turns within `most` marks. */
const slotFor = (turns: ReadonlyArray<TurnSummary>, most: number): number => slots.find(size => marksIn(turns, size) <= most) ?? coarsest

const grouped = (turns: ReadonlyArray<TurnSummary>, size: number): ReadonlyArray<RailGroup> => {
  const groups: Array<{ -readonly [K in keyof RailGroup]: RailGroup[K] }> = []
  for (const turn of turns) {
    const slot = String(Math.floor(turn.at / size))
    const last = groups.at(-1)
    if (last !== undefined && last.key === slot) {
      last.turns += 1
      last.to = turn.at
      last.changed = last.changed || turn.state === 'edited'
      last.failed = last.failed || turn.failed
      last.worked = longer(last.worked, turn)
      continue
    }
    groups.push({
      key: slot,
      day: RailTurns.dayKey(turn.at),
      first: turn,
      turns: 1,
      to: turn.at,
      changed: turn.state === 'edited',
      failed: turn.failed,
      worked: longer(null, turn),
    })
  }
  return groups
}

/** The rail's pure logic: how its turns become marks. */
export class RailTurns {
  /** How many marks the rail draws at most: what a column carries before its marks are smaller than a pointer. */
  static readonly marks = 40

  /** The reader's own day, as `2026-12-22`: what the rail compares to name the day where it changes. */
  static dayKey(at: number): string {
    const date = new Date(at)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${String(date.getFullYear())}-${month}-${day}`
  }

  /** The time slot these turns are grouped by, `0` for a mark per turn: a thread the rail carries whole draws each, as DSH's pill did. */
  static slotOf(turns: ReadonlyArray<TurnSummary>, most: number = RailTurns.marks): number {
    return turns.length <= most ? 0 : slotFor(turns, most)
  }

  /**
   * The rail's marks for these turns, oldest first, in the slot `slotOf` picks or in the one a rail already drew. Every
   * turn falls in exactly one group: a group is one time slot of turns, or a turn of its own, so a jump always lands on a turn and no turn is left out of the rail.
   */
  static groupsOf(turns: ReadonlyArray<TurnSummary>, options: { readonly most?: number; readonly slot?: number } = {}): ReadonlyArray<RailGroup> {
    const slot = options.slot ?? RailTurns.slotOf(turns, options.most)
    // Two turns a minute apart stay two marks.
    if (slot === 0)
      return turns.map(turn => ({
        key: String(turn.seq),
        day: RailTurns.dayKey(turn.at),
        first: turn,
        turns: 1,
        to: turn.at,
        changed: turn.state === 'edited',
        failed: turn.failed,
        worked: longer(null, turn),
      }))
    return grouped(turns, slot)
  }
}
