import assert from 'node:assert/strict'
import test from 'node:test'
import { bucket } from '../src/b.js'

test('a bucket rounds to its ten and an unset value lands in the first bucket', () => {
  assert.equal(bucket(47), 50)
  assert.equal(bucket(Number.NaN), 0)
})
