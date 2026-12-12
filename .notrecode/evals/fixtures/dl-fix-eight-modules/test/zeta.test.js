import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capitalize } from '../src/zeta.js'

test('capitalize', () => {
  assert.deepStrictEqual(capitalize('hello'), 'Hello')
})
