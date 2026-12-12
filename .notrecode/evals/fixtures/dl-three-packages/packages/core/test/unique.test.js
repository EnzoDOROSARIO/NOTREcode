import assert from 'node:assert/strict'
import { test } from 'node:test'
import { unique } from '../src/unique.js'

test('unique', () => {
  assert.deepStrictEqual(unique([3, 1, 3, 2, 1]), [3, 1, 2])
})
