import { assert, describe, it } from '@effect/vitest'
import { type CopiedMessage, copiedMessageMime, copiedMessageWebMime, CopiedMessages } from '../src/copied-message.ts'
import { CopyShapes } from '../src/clipboard.ts'

/**
 * The machine-readable half of a message's Copy (owner 2026-12-12): Markdown alone loses which artifact a reference points
 * at and which passage a blockquote quoted, so a paste into this app's own composer reads the message itself back instead.
 */

const shot = 'sha256:5f2d3b1a00000000000000000000000000000000000000000000000000000001'

const message: CopiedMessage = {
  version: 1,
  text: 'Ship it.',
  files: [
    { uri: `artifact:${shot}`, name: 'shot.png', mediaType: 'image/png', size: 2048 },
    { uri: `artifact:${shot}`, name: 'notes.txt', mediaType: 'text/plain', size: 12 },
  ],
  quotes: [
    { text: 'The watcher misses a read.', comment: 'Why twice?', messageId: 'm1' },
    { text: 'const retries = 2', comment: '', messageId: 'm2', path: 'src/retries.ts', startLine: 4, endLine: 4 },
  ],
}

/** What a pasted clipboard would answer for one type: a `DataTransfer`, or a stand-in in a test with no clipboard. */
const data = (types: Readonly<Record<string, string>>) => ({ getData: (type: string) => types[type] ?? '' })

describe('the message a Copy carries beside its Markdown', () => {
  it('reads back exactly what it wrote', () => {
    const encoded = CopiedMessages.encode(message)
    assert.deepStrictEqual(CopiedMessages.of(data({ [copiedMessageWebMime]: encoded })), message)
    assert.deepStrictEqual(CopiedMessages.of(data({ [copiedMessageMime]: encoded })), message, 'a browser that keeps the bare type restores too')
  })

  it('leaves a paste from anywhere else, or of another version, to that paste’s own text', () => {
    assert.isNull(CopiedMessages.of(null))
    assert.isNull(CopiedMessages.of(data({ 'text/plain': 'Ship it.' })))
    assert.isNull(CopiedMessages.of(data({ [copiedMessageWebMime]: 'not json' })))
    assert.isNull(CopiedMessages.of(data({ [copiedMessageWebMime]: JSON.stringify({ ...message, version: 2 }) })))
    assert.isNull(CopiedMessages.of(data({ [copiedMessageWebMime]: JSON.stringify({ version: 1, text: 'x' }) })), 'a message without its lists is no message')
  })

  it('copies a message of words alone, with no files and no quotes', () => {
    const plain = CopiedMessages.encode({ version: 1, text: 'Just words.', files: [], quotes: [] })
    assert.deepStrictEqual(CopiedMessages.of(data({ [copiedMessageMime]: plain })), { version: 1, text: 'Just words.', files: [], quotes: [] })
  })
})

describe('the shapes a message’s Copy offers the clipboard', () => {
  const markdown = 'Ship it.\n\n> The watcher misses a read.'
  const encoded = CopiedMessages.encode(message)

  it('offers the message format first, and the plain text in every shape', () => {
    const shapes = CopyShapes.of({ text: markdown, image: undefined, message: encoded })
    assert.isTrue(copiedMessageWebMime in (shapes[0] ?? {}), 'the richest shape carries the message')
    for (const shape of shapes) assert.strictEqual(shape['text/plain'] instanceof Blob, true, 'so a paste anywhere else stays readable')
    const last = shapes.at(-1) ?? {}
    assert.deepStrictEqual(Object.keys(last), ['text/plain'])
  })

  it('drops the message format, then the picture, as the browser refuses a type: the text is what survives', () => {
    const png = new Blob(['x'], { type: 'image/png' })
    const shapes = CopyShapes.of({ text: markdown, image: png, message: encoded })
    assert.isTrue(shapes.some(shape => copiedMessageWebMime in shape && 'image/png' in shape))
    assert.isTrue(
      shapes.some(shape => !(copiedMessageWebMime in shape) && 'image/png' in shape),
      'a browser without custom types still gets the picture',
    )
    assert.isTrue(
      shapes.some(shape => !('image/png' in shape) && 'text/plain' in shape),
      'and one without pictures still gets the Markdown',
    )
    assert.isTrue(
      CopyShapes.of({ text: markdown, image: undefined, message: '' }).every(shape => !(copiedMessageWebMime in shape)),
      'a message of words offers no format',
    )
  })
})
