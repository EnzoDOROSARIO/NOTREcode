import assert from 'node:assert/strict'
import { test } from 'node:test'
import { queryString } from '../src/queryString.js'

test('queryString', () => {
  assert.deepStrictEqual(queryString({ b: 'x y', a: 1 }), 'a=1&b=x%20y')
})
