import assert from 'node:assert/strict'
import { test } from 'node:test'
import { headingOf } from '../src/app.js'
import { cardOf } from '../src/card.js'

test('a heading has a slug id and a title-cased text', () => {
  assert.deepEqual(headingOf('getting started'), { id: 'getting-started', text: 'Getting Started' })
})

test('a card cuts its body at 40 characters', () => {
  assert.equal(cardOf('t', 'x'.repeat(50)).body.length, 40)
})
