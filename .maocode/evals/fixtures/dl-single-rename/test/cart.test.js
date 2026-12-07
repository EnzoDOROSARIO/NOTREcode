import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cartTotal } from '../src/cart.js'

test('cart', () => {
  assert.strictEqual(cartTotal([{ price: 5 }, { price: 5 }]), 12)
})
