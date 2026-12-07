import assert from 'node:assert/strict'
import test from 'node:test'
import { topN } from '../src/d.js'

test('topN returns the count largest numbers, largest first', () => {
  assert.deepEqual(topN([5, 1, 3], 2), [5, 3])
})
