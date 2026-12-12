import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slugify, titleCase, truncate } from '../src/strings.js'

test('slugify lowercases and dashes words', () => {
  assert.equal(slugify('  Hello, World! '), 'hello-world')
  assert.equal(slugify('Already-slugged'), 'already-slugged')
})

test('titleCase capitalizes each word', () => {
  assert.equal(titleCase('the quick fox'), 'The Quick Fox')
})

test('truncate keeps short text and cuts long text with an ellipsis', () => {
  assert.equal(truncate('short', 10), 'short')
  assert.equal(truncate('a longer sentence', 8), 'a longe…')
})
