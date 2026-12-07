import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseFlags } from '../src/parseFlags.js'

test('parseFlags', () => {
  assert.deepStrictEqual(parseFlags(['--name', 'x', '--dry']), { name: 'x', dry: true })
})
