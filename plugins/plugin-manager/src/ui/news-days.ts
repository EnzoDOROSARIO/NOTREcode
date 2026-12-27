import { TextKit } from '@notrecode/runtime-contracts/text'
import type { InstalledChange } from '../contracts.ts'

/** How the list is cut: a heading per day, or per week from Monday. */
type NewsSpan = 'day' | 'week'

export interface NewsSection {
  /** The day or the Monday it starts on, in the reader's own time: `2026-12-27`. */
  readonly key: string
  readonly title: string
  readonly changes: ReadonlyArray<InstalledChange>
}

const startOf = (at: number, by: NewsSpan): Date => {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  if (by === 'week') date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return date
}

const keyOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const weekTitle = (start: Date, now: number): string => {
  // Rounded, so the hour a clock change adds or takes never moves a week.
  const weeksBack = Math.round((startOf(now, 'week').getTime() - start.getTime()) / (7 * 86_400_000))
  if (weeksBack <= 0) return 'This week'
  return weeksBack === 1 ? 'Last week' : `Week of ${TextKit.day({ at: start.getTime(), now })}`
}

/** The changes under one heading per day or week, newest first, each in the order it came. */
const sections = (options: { readonly changes: ReadonlyArray<InstalledChange>; readonly by: NewsSpan; readonly now: number }): ReadonlyArray<NewsSection> => {
  const found = new Map<string, { readonly key: string; readonly title: string; readonly changes: Array<InstalledChange> }>()
  for (const change of options.changes) {
    const start = startOf(change.at, options.by)
    const key = keyOf(start)
    const section = found.get(key) ?? {
      key,
      title: options.by === 'week' ? weekTitle(start, options.now) : TextKit.day({ at: change.at, now: options.now }),
      changes: [],
    }
    section.changes.push(change)
    found.set(key, section)
  }
  return [...found.values()].sort((left, right) => right.key.localeCompare(left.key))
}

/** The changes by area, the area with the most first; two of one size keep the order they came in. */
const areas = (changes: ReadonlyArray<InstalledChange>): ReadonlyArray<{ readonly area: string; readonly changes: ReadonlyArray<InstalledChange> }> => {
  const found = new Map<string, Array<InstalledChange>>()
  for (const change of changes) found.set(change.area, [...(found.get(change.area) ?? []), change])
  return [...found].map(([area, own]) => ({ area, changes: own })).sort((left, right) => right.changes.length - left.changes.length)
}

/** Where a day's or a week's changes went, counted from the changes themselves: `Threads 4 · Memory 2 · Runs 1 · 3 other areas`. */
const summary = (changes: ReadonlyArray<InstalledChange>, named: number): string => {
  const all = areas(changes)
  // One area left over is named: "1 other area" would take as much room and say less.
  const shown = all.length === named + 1 ? all : all.slice(0, named)
  // Areas, not changes: a count of changes reads as the lines "Show more" hides.
  const rest = all.length - shown.length
  // A name and its count never part at a line's end.
  return [...shown.map(each => `${each.area} ${each.changes.length}`), ...(rest === 0 ? [] : [`${rest} other areas`])]
    .map(part => part.replaceAll(' ', '\u00a0'))
    .join(' · ')
}

export class NewsDays {
  static readonly sections = sections
  static readonly areas = areas
  static readonly summary = summary
}
