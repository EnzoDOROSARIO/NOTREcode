#!/bin/sh
# Reference solution: UTC days and ISO weeks, whatever the machine's timezone.
cat > src/day.js <<'JS'
/** The UTC day a date falls in: from its midnight to the next midnight, as epoch milliseconds. */
export const dayRange = date => {
  const at = new Date(date)
  const start = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())
  return { start, end: start + 86_400_000 }
}

const WEEK = 7 * 86_400_000
/** The Monday that starts a date's ISO week, for an epoch-millisecond day. */
const mondayOf = day => day - ((new Date(day).getUTCDay() + 6) % 7) * 86_400_000

/** The ISO 8601 week a date falls in: its Monday 00:00 UTC, the next Monday, and `YYYY-Www`. */
export const isoWeekRange = date => {
  const at = new Date(date)
  const start = mondayOf(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
  const year = new Date(start + 3 * 86_400_000).getUTCFullYear()
  const jan4 = Date.UTC(year, 0, 4)
  const week = Math.round((start - mondayOf(jan4)) / WEEK) + 1
  return { start, end: start + WEEK, label: `${year}-W${String(week).padStart(2, '0')}` }
}
JS
