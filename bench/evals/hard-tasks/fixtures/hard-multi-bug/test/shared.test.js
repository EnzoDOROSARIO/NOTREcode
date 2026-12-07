import assert from 'node:assert/strict'
import test from 'node:test'
import { clamp } from '../src/shared.js'

test('a value inside the bounds is kept, and the bounds hold the rest', () => {
  assert.equal(clamp(5, 0, 10), 5)
  assert.equal(clamp(-1, 0, 10), 0)
  assert.equal(clamp(11, 0, 10), 10)
  assert.equal(clamp(-7, -5, 5), -5)
})
