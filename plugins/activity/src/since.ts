/**
 * `30m` / `2h` / `7d` to milliseconds. The input Schema already rejects anything else, so this is the one place the units
 * live; `activity.list` turns the window into an absolute cutoff with `Clock.currentTimeMillis` (TestClock-friendly).
 */

const unitMillis = new Map([
  ['m', 60_000],
  ['h', 3_600_000],
  ['d', 86_400_000],
])

export const parseSince = (text: string): number => {
  const unit = text.slice(-1)
  const scale = unitMillis.get(unit)
  if (scale === undefined) throw new Error(`unknown since unit ${unit}: activity.list accepts m, h or d`)
  const amount = Number(text.slice(0, -1))
  if (!Number.isSafeInteger(amount)) throw new Error(`since ${text} is not a whole number of ${unit}`)
  return amount * scale
}
