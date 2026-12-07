import assert from 'node:assert/strict'
import { test } from 'node:test'
import { average } from '../src/eta.js'

test('average', () => {
  assert.deepStrictEqual(average([2, 4, 6]), 4)
})
