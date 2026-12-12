import assert from 'node:assert/strict'
import { test } from 'node:test'
import { largest } from '../src/gamma.js'

test('largest', () => {
  assert.deepStrictEqual(largest([3, 9, 2]), 9)
})
