import { assert, describe, it } from '@effect/vitest'
import { findMatches, splitPieces } from '../src/ui/files-text.ts'

/** The Files panel's find (VS Code's ⌘F box): where a query matches, and how a coloured line splits around a match. */
describe('the Files panel text', () => {
  it('finds every case-insensitive occurrence, line by line, in reading order', () => {
    assert.deepStrictEqual(findMatches({ text: 'Retry retry\nnone\nRETRY', query: 'retry' }), [
      { line: 1, start: 0, end: 5 },
      { line: 1, start: 6, end: 11 },
      { line: 3, start: 0, end: 5 },
    ])
    assert.deepStrictEqual(findMatches({ text: 'aaaa', query: 'aa' }), [
      { line: 1, start: 0, end: 2 },
      { line: 1, start: 2, end: 4 },
    ])
    assert.deepStrictEqual(findMatches({ text: 'anything', query: '' }), [])
  })

  it('cuts a line’s coloured tokens at the edges of its matches and keeps each token’s colour', () => {
    const pieces = splitPieces({
      tokens: [
        { text: 'const', tone: 'keyword' },
        { text: ' retry = 1', tone: null },
      ],
      ranges: [{ start: 3, end: 9, index: 4 }],
    })
    assert.deepStrictEqual(pieces, [
      { text: 'con', tone: 'keyword', match: null },
      { text: 'st', tone: 'keyword', match: 4 },
      { text: ' ret', tone: null, match: 4 },
      { text: 'ry = 1', tone: null, match: null },
    ])
    assert.strictEqual(pieces.map(piece => piece.text).join(''), 'const retry = 1')
  })
})
