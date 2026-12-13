/** The day a date falls in: from its midnight to the next midnight, as epoch milliseconds. */
export const dayRange = date => {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start.getTime() + 86_400_000)
  return { start: start.getTime(), end: end.getTime() }
}

/** The ISO week a date falls in. Not implemented yet. */
export const isoWeekRange = date => {
  throw new Error('TODO: isoWeekRange')
}
