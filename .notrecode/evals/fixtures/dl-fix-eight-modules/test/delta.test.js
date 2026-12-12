import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clamp } from '../src/delta.js'

test('clamp', () => {
  assert.deepStrictEqual(clamp(5, 0, 10), 5)
  assert.deepStrictEqual(clamp(-1, 0, 10), 0)
  assert.deepStrictEqual(clamp(11, 0, 10), 10)
})
