import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reverseWords } from '../src/beta.js'

test('reverseWords', () => {
  assert.deepStrictEqual(reverseWords('a b c'), 'c b a')
})
