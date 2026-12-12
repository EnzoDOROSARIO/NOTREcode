import { assert, describe, it } from '@effect/vitest'
import { FilesText } from '../src/ui/files-text.ts'
import { Highlight } from '@notrecode/web-plugin/highlight'

/** The Files panel's find (VS Code's ⌘F box): where a query matches, and how a coloured line splits around a match. */
describe('the Files panel text', () => {
  it('finds every case-insensitive occurrence, line by line, in reading order', () => {
    assert.deepStrictEqual(FilesText.findMatches({ text: 'Retry retry\nnone\nRETRY', query: 'retry' }), [
      { line: 1, start: 0, end: 5 },
      { line: 1, start: 6, end: 11 },
      { line: 3, start: 0, end: 5 },
    ])
    assert.deepStrictEqual(FilesText.findMatches({ text: 'aaaa', query: 'aa' }), [
      { line: 1, start: 0, end: 2 },
      { line: 1, start: 2, end: 4 },
    ])
    assert.deepStrictEqual(FilesText.findMatches({ text: 'anything', query: '' }), [])
  })

  // A Markdown file opened anywhere on the machine resolves its links from its own absolute folder, and keeps the root.
  it('resolves a document’s links from an absolute file, keeping the path absolute', () => {
    assert.strictEqual(FilesText.resolveLink({ from: '/Users/me/notes/a.md', target: 'b.md' }), '/Users/me/notes/b.md')
    assert.strictEqual(FilesText.resolveLink({ from: '/Users/me/notes/a.md', target: '../specs/c.md' }), '/Users/me/specs/c.md')
    assert.strictEqual(FilesText.resolveLink({ from: 'docs/a.md', target: '/root.md' }), 'root.md')
    assert.strictEqual(FilesText.resolveLink({ from: 'docs/a.md', target: './b.md' }), 'docs/b.md')
  })

  // Zed's gutter: an added line by its number now, a deleted run above the next line the hunk keeps or adds.
  it('places a change’s added lines and deleted runs on the file as it is now', () => {
    const changes = FilesText.lineChanges([
      {
        newStart: 3,
        newLines: 4,
        lines: [
          { kind: 'context', text: 'c', oldLine: 3, newLine: 3 },
          { kind: 'delete', text: 'old d', oldLine: 4, newLine: null },
          { kind: 'delete', text: 'old e', oldLine: 5, newLine: null },
          { kind: 'add', text: 'new d', oldLine: null, newLine: 4 },
          { kind: 'context', text: 'f', oldLine: 6, newLine: 5 },
          { kind: 'add', text: 'g', oldLine: null, newLine: 6 },
        ],
      },
      {
        newStart: 9,
        newLines: 1,
        lines: [
          { kind: 'context', text: 'i', oldLine: 10, newLine: 9 },
          { kind: 'delete', text: 'gone', oldLine: 11, newLine: null },
        ],
      },
    ])
    assert.deepStrictEqual([...changes.added], [4, 6])
    assert.deepStrictEqual(
      [...changes.deletedBefore.entries()],
      [
        [
          4,
          [
            { text: 'old d', oldLine: 4 },
            { text: 'old e', oldLine: 5 },
          ],
        ],
        [10, [{ text: 'gone', oldLine: 11 }]],
      ],
    )
  })

  it('cuts a line’s coloured tokens at the edges of its matches and keeps each token’s colour', () => {
    const pieces = Highlight.splitPieces({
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
