import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calc, withTax } from '../src/tax.js'

test('tax', () => {
  assert.strictEqual(calc(10), 2)
  assert.strictEqual(withTax(10), 12)
})
