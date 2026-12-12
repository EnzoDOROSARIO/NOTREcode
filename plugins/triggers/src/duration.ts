/** The time units a duration may name, in milliseconds; an unknown word has no entry. */
interface DurationUnits {
  readonly [unit: string]: number
}

const units: DurationUnits = {
  ms: 1,
  millisecond: 1,
  milli: 1,
  millis: 1,
  s: 1_000,
  sec: 1_000,
  second: 1_000,
  m: 60_000,
  min: 60_000,
  minute: 60_000,
  h: 3_600_000,
  hour: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  w: 604_800_000,
  week: 604_800_000,
}

/** `30m`, `1.5h`, `90s`, `2d`, `30 minutes`, `1 hour`; undefined when unreadable or not positive. */
const parseDuration = (text: string): number | undefined => {
  const parsed = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(text.trim())
  if (parsed === null) return undefined
  const word = (parsed[2] ?? '').toLowerCase()
  const unit = units[word] ?? units[word.replace(/s$/, '')]
  if (unit === undefined) return undefined
  const millis = Math.round(Number(parsed[1]) * unit)
  return millis > 0 ? millis : undefined
}

/** `30m` → `30 minutes`, for summaries. */
const describeDuration = (millis: number): string => {
  const pick = [
    [604_800_000, 'week'],
    [86_400_000, 'day'],
    [3_600_000, 'hour'],
    [60_000, 'minute'],
    [1_000, 'second'],
  ] as const
  for (const [size, unit] of pick) if (millis % size === 0) return `${millis / size} ${unit}${millis / size === 1 ? '' : 's'}`
  return `${millis} ms`
}

/** Epoch millis from a number or an ISO date; undefined when unreadable. */
const parseInstant = (value: number | string): number | undefined => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

/** Durations (`30m`, `2 hours`) and instants (ISO, epoch millis) as triggers and `notre wake` read them. */
export const Durations = { parse: parseDuration, describe: describeDuration, parseInstant }
