/**
 * `30m` / `2h` / `7d`: one Schema for the time window `activity.list` accepts, plus the read of it as milliseconds. The
 * input contract validates the text, so a window that names no unit, or an amount past a safe integer, is a decode
 * failure at the boundary; nothing parses the text again and no operation body throws.
 */
import { Effect, Schema, SchemaGetter, SchemaIssue } from 'effect'

/** Milliseconds in one unit: a window names one of the three, and `m` is the smallest, so every window is whole minutes. */
const unitMillis = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const

type Unit = keyof typeof unitMillis

const isUnit = (unit: string): unit is Unit => unit === 'm' || unit === 'h' || unit === 'd'

/**
 * The window a person types; anything else is a decode failure, not a value an operation has to read. The amount is
 * capped at eight digits so every window fits a safe integer (`99999999d` is 8.6e15 ms), which a second `check` could
 * state too -- at the price of the field's description in the generated JSON Schema, which Effect Schema drops when a
 * schema carries two checks.
 */
const windowPattern = /^\d{1,8}[mhd]$/

/** The milliseconds a window stands for, or undefined when the text names no unit (the Schema rejects those first). */
const millisOf = (text: string): number | undefined => {
  const unit = text.slice(-1)
  if (!isUnit(unit)) return undefined
  const amount = Number(text.slice(0, -1))
  return Number.isSafeInteger(amount) ? amount * unitMillis[unit] : undefined
}

/** The largest unit that divides the window exactly: `7d` encodes as itself, `90m` never becoming `1.5h`. */
const windowOf = (millis: number): string =>
  millis % unitMillis.d === 0 ? `${millis / unitMillis.d}d` : millis % unitMillis.h === 0 ? `${millis / unitMillis.h}h` : `${millis / unitMillis.m}m`

const invalidWindow = (text: string) =>
  new SchemaIssue.InvalidValue({
    message: `${text} is not a time window: use a whole number of minutes, hours or days that fits a clock (30m, 2h, 7d)`,
  })

/**
 * The one time window format `activity.list` accepts: `30m`, `2h`, `7d`. The text is what a CLI flag, an MCP call or a
 * peer sends, and the amount is checked here so an overflowing window never reaches an operation body.
 */
export const Since = Schema.String.check(Schema.isPattern(windowPattern))

/** The same window read as milliseconds: the transform `activity.list` uses, so the units live in this one place. */
const SinceMillis = Since.pipe(
  Schema.decodeTo(Schema.Int, {
    decode: SchemaGetter.transformEffect((text: string) => {
      const millis = millisOf(text)
      return millis === undefined ? Effect.fail(invalidWindow(text)) : Effect.succeed(millis)
    }),
    encode: SchemaGetter.transform(windowOf),
  }),
)

/**
 * A window as milliseconds, or none when the text is not one the Schema accepts: a body reads it without parsing, and a
 * window the input contract already refused answers none rather than throwing.
 */
export const sinceMillis = Schema.decodeUnknownOption(SinceMillis)

/**
 * A window as milliseconds, for a caller that already holds one the pattern accepted. The Schema does the validating, so
 * an impossible window fails as its decode error rather than a hand-written throw.
 */
export const parseSince = Schema.decodeUnknownSync(SinceMillis)
