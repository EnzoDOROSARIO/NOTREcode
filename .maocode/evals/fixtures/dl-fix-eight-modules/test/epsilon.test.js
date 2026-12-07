import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isEven } from '../src/epsilon.js'

test('isEven', () => {
  assert.deepStrictEqual(isEven(4), true)
  assert.deepStrictEqual(isEven(3), false)
})
