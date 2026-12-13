import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCsv, toCsv } from '../src/csv.js'

test('joins rows with CRLF and cells with commas', () => {
  assert.equal(
    toCsv([
      ['a', 'b'],
      ['c', 'd'],
    ]),
    'a,b\r\nc,d',
  )
})

test('a cell holding a comma is quoted', () => {
  assert.equal(toCsv([['a,b', 'c']]), '"a,b",c')
})

test('parseCsv reads back what toCsv wrote, quotes and newlines included', () => {
  const rows = [
    ['a', 'b,c'],
    ['say "hi"', ''],
    ['two\nlines', 'x'],
  ]
  assert.deepEqual(parseCsv(toCsv(rows)), rows)
})
