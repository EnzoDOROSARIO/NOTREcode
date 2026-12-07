import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slugify } from '../src/slugify.js'

test('slugify', () => {
  assert.deepStrictEqual(slugify('Hello, World!'), 'hello-world')
  assert.deepStrictEqual(slugify('  a--b  '), 'a-b')
})
