import assert from 'node:assert/strict'
import test from 'node:test'
import { mean } from '../src/c.js'

test('the mean of an empty list is 0', () => {
  assert.equal(mean([]), 0)
  assert.equal(mean([2, 4]), 3)
})
