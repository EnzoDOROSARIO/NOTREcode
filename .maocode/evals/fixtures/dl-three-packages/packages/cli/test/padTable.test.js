import assert from 'node:assert/strict'
import { test } from 'node:test'
import { padTable } from '../src/padTable.js'

test('padTable', () => {
  assert.deepStrictEqual(padTable([['a', 'bb'], ['ccc', 'd']]), ['a    bb', 'ccc  d'])
})
