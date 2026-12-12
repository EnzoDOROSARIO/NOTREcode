import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sumTo } from '../src/alpha.js'

test('sumTo', () => {
  assert.deepStrictEqual(sumTo(4), 10)
  assert.deepStrictEqual(sumTo(1), 1)
})
