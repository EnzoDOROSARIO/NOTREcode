import assert from 'node:assert/strict'
import { test } from 'node:test'
import { total } from '../src/cart.js'

test('sums price times quantity', () => {
  assert.equal(total([{ price: 2.5, qty: 4 }]), 10)
})

test('takes a percentage discount off the subtotal', () => {
  assert.equal(total([{ price: 20, qty: 2 }], { discountPercent: 10 }), 36)
})

test('adds tax after the discount', () => {
  assert.equal(total([{ price: 50, qty: 1 }], { discountPercent: 20, taxRate: 0.25 }), 50)
})
