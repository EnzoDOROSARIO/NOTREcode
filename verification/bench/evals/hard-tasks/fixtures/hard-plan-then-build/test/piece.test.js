import assert from 'node:assert/strict'
import test from 'node:test'
import { pieceOf } from '../src/piece.js'

test('a position falls in the piece size', () => {
  assert.equal(pieceOf(7, 3), 2)
})
