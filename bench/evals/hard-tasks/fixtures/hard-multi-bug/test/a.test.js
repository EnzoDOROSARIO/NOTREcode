import assert from 'node:assert/strict'
import test from 'node:test'
import { barWidth } from '../src/a.js'

test('a bar width is held inside 0 to 100, and an unset score draws nothing', () => {
  assert.equal(barWidth(120), 100)
  assert.equal(barWidth(-3), 0)
  assert.equal(barWidth(Number.NaN), 0)
})
