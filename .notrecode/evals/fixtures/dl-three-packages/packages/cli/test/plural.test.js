import assert from 'node:assert/strict'
import { test } from 'node:test'
import { plural } from '../src/plural.js'

test('plural', () => {
  assert.deepStrictEqual(plural(1, 'file'), '1 file')
  assert.deepStrictEqual(plural(3, 'file'), '3 files')
})
