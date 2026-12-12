import assert from 'node:assert/strict'
import { test } from 'node:test'
import { page, pageCount } from '../src/page.js'

const items = [1, 2, 3, 4, 5, 6, 7]

test('pages are 1-based and hold size items', () => {
  assert.deepEqual(page(items, 1, 3), [1, 2, 3])
  assert.deepEqual(page(items, 3, 3), [7])
})

test('a partial last page counts', () => {
  assert.equal(pageCount(items, 3), 3)
})
