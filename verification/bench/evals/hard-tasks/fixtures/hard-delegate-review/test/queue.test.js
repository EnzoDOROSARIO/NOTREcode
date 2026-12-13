import assert from 'node:assert/strict'
import test from 'node:test'
import { pages } from '../src/queue.js'

test('the last page holds the remainder', () => {
  assert.deepEqual(pages([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
})
