import assert from 'node:assert/strict'
import test from 'node:test'
import { dayRange, isoWeekRange } from '../src/day.js'
import { bucketOf } from '../src/report.js'

test('a day starts at its UTC midnight and is 24 hours wide', () => {
  const { start, end } = dayRange(new Date('2026-06-15T13:37:00Z'))
  assert.equal(start, Date.UTC(2026, 5, 15))
  assert.equal(end, Date.UTC(2026, 5, 16))
})

test('a day bucket is labelled with its UTC date', () => {
  assert.equal(bucketOf(new Date('2026-06-15T23:30:00Z')).label, '2026-06-15')
})

test('an ISO week starts on its Monday and carries its ISO year and week', () => {
  const week = isoWeekRange(new Date('2026-01-01T10:00:00Z'))
  assert.equal(week.label, '2026-W01')
  assert.equal(week.start, Date.UTC(2025, 11, 29))
  assert.equal(week.end, Date.UTC(2026, 0, 5))
})
