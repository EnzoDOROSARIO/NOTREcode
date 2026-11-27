import { DateTime, Effect, Option } from 'effect'
import { type QuietHours, QuietHoursZoneUnknown, type WallClock, type Weekday } from './contracts.ts'

/** The moment one quiet-hours window is evaluated at, in the zone it names. */
export interface QuietMoment {
  /** Whether the window is in effect, so a non-breaking event should be held back. */
  readonly quiet: boolean
  /** The weekday the window belongs to: the day it opened, which is yesterday for the morning tail of an overnight window. */
  readonly weekday: Weekday
  /** Local minutes since midnight in the window's zone. */
  readonly minute: number
}

/** JS `Date#getUTCDay` numbering is Sunday-first; this is the same week in that order. */
const weekdaysInJsOrder = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const satisfies ReadonlyArray<Weekday>

const previousWeekday = {
  monday: 'sunday',
  tuesday: 'monday',
  wednesday: 'tuesday',
  thursday: 'wednesday',
  friday: 'thursday',
  saturday: 'friday',
  sunday: 'saturday',
} as const satisfies Readonly<Record<Weekday, Weekday>>

/** Local minutes since midnight of one `HH:MM` wall time; the schema already guarantees the shape. */
const localMinute = (wall: WallClock): number => {
  const [hour = '0', minute = '0'] = wall.split(':')
  return Number(hour) * 60 + Number(minute)
}

/**
 * One person's quiet window, read in the zone they chose. Pure: the caller supplies the instant, so a test can put it
 * across midnight, on a DST change or inside a repeated hour without waiting.
 */
export class QuietHoursWindow {
  /**
   * Whether the window is in effect at `at`. `None` means the zone is unknown to this process, never "not quiet by
   * guess": a window that cannot be read cannot silence a notification, and `assertZone` refuses one before it is
   * stored.
   */
  static readonly moment = (input: { readonly quiet: QuietHours; readonly at: number }): Option.Option<QuietMoment> => {
    const zoned = DateTime.setZoneNamed(input.quiet.zone)(DateTime.makeUnsafe(input.at))
    if (Option.isNone(zoned)) return Option.none()
    const parts = DateTime.toParts(zoned.value)
    const today = weekdaysInJsOrder[parts.weekDay]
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
  static readonly active = (input: { readonly quiet: QuietHours; readonly at: number }): boolean => {
    const moment = QuietHoursWindow.moment(input)
    return Option.isSome(moment) && moment.value.quiet
  }

  /**
   * Refuse a zone this process cannot read, before a window is stored: a window under an unknown zone could never be
   * honored, and the person would believe their quiet hours apply.
   */
  static readonly assertZone = (zone: string): Effect.Effect<void, QuietHoursZoneUnknown> =>
    Option.match(DateTime.zoneMakeNamed(zone), {
      onNone: () =>
        Effect.fail(
          new QuietHoursZoneUnknown({
            zone,
            message: `"${zone}" is not an IANA time zone this process knows`,
            hint: 'Use the IANA id of the zone the person lives in, like "Europe/Paris" or "America/New_York"; quiet hours are never read in the process zone.',
          }),
        ),
      onSome: () => Effect.void,
    })
}
