import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as math from '../src/index.js'

test('each operation', () => {
  assert.equal(math.add(2, 3), 5)
  assert.equal(math.sub(2, 3), -1)
  assert.equal(math.mul(2, 3), 6)
  assert.equal(math.div(6, 3), 2)
  assert.equal(math.mod(7, 3), 1)
  assert.equal(math.pow(2, 3), 8)
  assert.equal(math.min(2, 3), 2)
  assert.equal(math.max(2, 3), 3)
  assert.equal(math.abs(-2), 2)
  assert.equal(math.neg(2), -2)
})
