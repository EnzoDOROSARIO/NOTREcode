import assert from 'node:assert/strict'
import test from 'node:test'
import { windows } from '../src/window.js'

test('chunks items into windows of size', () => {
  assert.deepEqual(windows([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
})

test('a window size below one is refused', () => {
  assert.throws(() => windows([1], 0), RangeError)
})
