import { dayRange } from './day.js'

/** A report row's bucket: its label from the day the date falls in, and the day's width. */
export const bucketOf = date => {
  const { start, end } = dayRange(date)
  return { label: new Date(start).toISOString().slice(0, 10), start, end }
}
