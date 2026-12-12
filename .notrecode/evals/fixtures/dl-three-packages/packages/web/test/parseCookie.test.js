import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseCookie } from '../src/parseCookie.js'

test('parseCookie', () => {
  assert.deepStrictEqual(parseCookie('a=1; b=two'), { a: '1', b: 'two' })
})
