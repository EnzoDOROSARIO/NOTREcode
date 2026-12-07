import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countVowels } from '../src/theta.js'

test('countVowels', () => {
  assert.deepStrictEqual(countVowels('tutu bea'), 4)
})
