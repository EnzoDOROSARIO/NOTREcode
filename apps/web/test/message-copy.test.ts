import { assert, describe, it } from '@effect/vitest'
import type { Quote } from '@notrecode/threads/contracts'
import { CopiedMessages } from '@notrecode/web-plugin/copied-message'
import { messageCopyPayload, messageCopyTip } from '@notrecode/threads/web/message-copy'

/**
 * What a message's Copy puts on the clipboard: the Markdown with its text, the passages it quotes (annotations) and its
 * files as references, the uri of the image the clipboard may also carry as a picture, and the message itself, which a
 * paste into this app's own composer reads back to restore the attachments and the annotations.
 */

const read = (payload: { readonly message: string }) => CopiedMessages.of({ getData: () => payload.message })

const quote = (seed: Partial<Quote> & Pick<Quote, 'text'>): Quote => ({
  comment: '',
  messageId: 'm1',
  ...seed,
})

describe('the copy payload of a message', () => {
  it('carries the text, each annotation as a blockquote with its comment, and each file as a Markdown reference', () => {
    const payload = messageCopyPayload({
      text: 'Ship it.\n\nWith the fix below.',
      quotes: [
        quote({ text: 'The watcher misses a read.', comment: 'Why twice?' }),
        quote({ text: 'const retries = 2', comment: '', path: 'src/retries.ts', startLine: 4, endLine: 4 }),
      ],
      files: [
        { uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 2048 },
        { uri: 'artifact:notes', name: 'notes.txt', mediaType: 'text/plain', size: 12 },
      ],
    })
    assert.strictEqual(
      payload.text,
      [
        'Ship it.\n\nWith the fix below.',
        '> The watcher misses a read.\n>\n> Comment: Why twice?',
        '> const retries = 2',
        '![shot.png](artifact:shot)',
        '[notes.txt](artifact:notes)',
      ].join('\n\n'),
    )
    assert.strictEqual(payload.imageUri, 'artifact:shot', 'the first image is the one the clipboard may also carry')
  })

  it('copies a message of only files, or only its text, without empty sections', () => {
    assert.strictEqual(
      messageCopyPayload({
        text: '   ',
        quotes: [],
        files: [{ uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 1 }],
      }).text,
      '![shot.png](artifact:shot)',
    )
    assert.deepStrictEqual(messageCopyPayload({ text: 'Just words.', quotes: [], files: [] }), { text: 'Just words.', imageUri: '', message: '' })
    assert.deepStrictEqual(messageCopyPayload({ text: '', quotes: [], files: [] }), { text: '', imageUri: '', message: '' })
  })

  it('names in its tip what this page can copy: images only where the clipboard takes them, otherwise their links and the fix', () => {
    assert.strictEqual(messageCopyTip({ imagesCopy: true }), 'Copy text, annotations and images')
    assert.strictEqual(messageCopyTip({ imagesCopy: false }), 'Copy text, annotations and image links (open NOTREcode over https to copy images)')
  })

  it('carries the message itself, so a paste into this app puts its files and annotations back', () => {
    const payload = messageCopyPayload({
      text: 'Ship it.  ',
      quotes: [
        quote({ text: 'The watcher misses a read.', comment: 'Why twice?' }),
        quote({ text: 'const retries = 2', path: 'src/retries.ts', startLine: 4, endLine: 4 }),
      ],
      files: [
        { uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 2048, imageRef: '@Image1' },
        { uri: 'artifact:notes', name: 'notes.txt', mediaType: 'text/plain', size: 12 },
      ],
    })
    assert.deepStrictEqual(read(payload), {
      version: 1,
      text: 'Ship it.',
      files: [
        // The `@ImageN` the words name the picture by travels too, so the restored picture answers to it again.
        { uri: 'artifact:shot', name: 'shot.png', mediaType: 'image/png', size: 2048, imageRef: '@Image1' },
        { uri: 'artifact:notes', name: 'notes.txt', mediaType: 'text/plain', size: 12 },
      ],
      quotes: [
        { text: 'The watcher misses a read.', comment: 'Why twice?', messageId: 'm1' },
        { text: 'const retries = 2', comment: '', messageId: 'm1', path: 'src/retries.ts', startLine: 4, endLine: 4 },
      ],
    })
    assert.strictEqual(
      payload.text,
      [
        'Ship it.',
        '> The watcher misses a read.\n>\n> Comment: Why twice?',
        '> const retries = 2',
        '![shot.png](artifact:shot)',
        '[notes.txt](artifact:notes)',
      ].join('\n\n'),
    )
  })

  it('carries no message format for a message of words alone: its Markdown is all there is to put back', () => {
    assert.strictEqual(messageCopyPayload({ text: 'Just words.', quotes: [], files: [] }).message, '')
    assert.deepStrictEqual(read(messageCopyPayload({ text: '', quotes: [quote({ text: 'a passage' })], files: [] }))?.quotes, [
      { text: 'a passage', comment: '', messageId: 'm1' },
    ])
  })

  it('names a file by its uri when it has no name, and never marks a non-image as one', () => {
    const payload = messageCopyPayload({ text: '', quotes: [], files: [{ uri: 'artifact:raw', name: '', mediaType: 'application/pdf', size: 3 }] })
    assert.strictEqual(payload.text, '[artifact:raw](artifact:raw)')
    assert.strictEqual(payload.imageUri, '')
  })
})
