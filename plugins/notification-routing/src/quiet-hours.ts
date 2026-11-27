import { DateTime, Option } from 'effect'
import type { QuietHours, WallClock, Weekday } from './contracts.ts'

/** The moment one quiet-hours window is evaluated at, in the zone it names. */
export interface QuietMoment {
  /** Whether the window is in effect, so a non-breaking event should be held back. */
  readonly quiet: boolean
  /** The weekday the window belongs to: the day it opened, which is yesterday for the morning tail of an overnight window. */
  readonly weekday: Weekday
  /** Local minutes since midnight in the window's zone. */
  readonly minute: number
}

/** JS `Date#getUTCDay` numbering (0 = Sunday) to this module's weekday. */
const weekdayOfJsDay: Readonly<Record<number, Weekday>> = {
  0: 'sunday',
  1: 'monday',
  2: 'tuesday',
  3: 'wednesday',
  4: 'thursday',
  5: 'friday',
  6: 'saturday',
}

const previousWeekday: Readonly<Record<Weekday, Weekday>> = {
  monday: 'sunday',
  tuesday: 'monday',
  wednesday: 'tuesday',
  thursday: 'wednesday',
  friday: 'thursday',
  saturday: 'friday',
  sunday: 'saturday',
}

/** Local minutes since midnight of one `HH:MM` wall time; the schema already guarantees the shape. */
export const localMinute = (wall: WallClock): number => {
  const [hour = '0', minute = '0'] = wall.split(':')
  return Number(hour) * 60 + Number(minute)
}

/**
 * Whether one quiet-hours window is in effect at `at`, read in the zone it names. Pure: the caller supplies the
 * instant, so a test can put it across midnight, on a DST change or inside a repeated hour without waiting.
 *
 * `None` means the zone is unknown to this process, never "not quiet by guess": a window that cannot be read cannot
 * silence a notification, and the setter refuses an unknown zone before it is stored.
 */
export const quietMoment = (input: { readonly quiet: QuietHours; readonly at: number }): Option.Option<QuietMoment> => {
  const zoned = DateTime.setZoneNamed(input.quiet.zone)(DateTime.makeUnsafe(input.at))
  if (Option.isNone(zoned)) return Option.none()
  const parts = DateTime.toParts(zoned.value)
  const today = weekdayOfJsDay[parts.weekDay]
  if (today === undefined) return Option.none()
  const minute = parts.hour * 60 + parts.minute
  const start = localMinute(input.quiet.start)
  const end = localMinute(input.quiet.end)
  // An empty window is no window: the setter refuses `start === end`, so it never swallows a whole day here.
  if (start === end) return Option.some({ quiet: false, weekday: today, minute })
  if (start < end) return Option.some({ quiet: input.quiet.days.includes(today) && minute >= start && minute < end, weekday: today, minute })
  // Overnight: before `end` the window still running opened the day before.
  const owner = minute < end ? previousWeekday[today] : today
  return Option.some({ quiet: input.quiet.days.includes(owner) && (minute >= start || minute < end), weekday: owner, minute })
}

/** Whether the window is in effect at `at`; an unknown zone is not quiet, so a notification is never swallowed. */
export const quietAt = (input: { readonly quiet: QuietHours; readonly at: number }): boolean => {
  const moment = quietMoment(input)
  return Option.isSome(moment) && moment.value.quiet
}
