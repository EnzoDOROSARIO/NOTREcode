import { Schema } from 'effect'

/**
 * The routing policy contract: who a notification event reaches and which channels each recipient actually gets, after
 * their own preferences, mutes, device permissions and quiet hours. A producer never imports this module; the neutral
 * event and the delivery seam live in `@maocode/runtime-contracts/notifications`.
 */

const BoundedId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))

/** The weekdays a quiet-hours window can open on, in ISO order. */
export const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const
export const Weekday = Schema.Literals(weekdays)
export type Weekday = typeof Weekday.Type

/** One local wall-clock time, `HH:MM`, in the zone its quiet-hours window names. */
export const WallClock = Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u))
export type WallClock = typeof WallClock.Type

/**
 * When a person does not want to be interrupted: a local window in one IANA zone, on selected weekdays, opening at
 * `start` and closing at `end`. A window whose `end` is earlier than its `start` runs overnight, so `22:00`–`07:00`
 * opened on Wednesday is quiet until Thursday morning.
 */
export const QuietHours = Schema.Struct({
  /** An IANA zone id from the person's own preference; never the process zone or a guessed locale. */
  zone: BoundedId,
  /** The weekdays the window opens on. */
  days: Schema.Array(Weekday),
  start: WallClock,
  end: WallClock,
  /**
   * Whether `blocking` events still interrupt inside this window. Absent, the installation's policy decides (blocking
   * by default). This can only narrow a quiet window; it never overrides OS Focus or a refused permission.
   */
  breakthrough: Schema.optionalKey(Schema.Boolean),
})
export type QuietHours = typeof QuietHours.Type

/** The chosen zone is not an IANA id this process knows, so its quiet hours cannot be honored. */
export class QuietHoursZoneUnknown extends Schema.TaggedError<QuietHoursZoneUnknown>()('QuietHoursZoneUnknown', {
  zone: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}
