import assert from 'node:assert/strict'
import test from 'node:test'
import { parseCents } from '../src/parse.js'

test('a decimal amount becomes integer cents, without losing one to the float', () => {
  assert.equal(parseCents('12.34'), 1234)
  assert.equal(parseCents('0.07'), 7)
})
