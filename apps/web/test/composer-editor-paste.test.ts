// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { copiedMessageWebMime, CopiedMessages } from '@notrecode/web-plugin/copied-message'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'

/**
 * Owner 2026-12-12: a message copied from this app carries its attachments and annotations beside its text. Pasted back into
 * the composer, the draft takes the message's words alone -- the files become attachments again and the quoted passages
 * become annotations again -- while a paste from any other app stays the plain text it was.
 */

/** A field in the composer, holding `value`, as the composer draws it. */
const editor = (value: string) => {
  defineComposerEditor()
  const field = document.createElement(ComposerEditor.tag)
  assert.instanceOf(field, ComposerEditor)
  document.body.replaceChildren(field)
  field.value = value
  return field
}

const paste = (field: ComposerEditor, data: Readonly<Record<string, string>>) => {
  const transfer = new DataTransfer()
  for (const [type, value] of Object.entries(data)) transfer.setData(type, value)
  field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
}

const copied = CopiedMessages.encode({
  version: 1,
  text: 'Here it is.',
  files: [{ uri: 'artifact:sha256:abc', name: 'shot.png', mediaType: 'image/png', size: 2048 }],
  quotes: [{ text: 'The watcher misses a read.', comment: 'Why twice?', messageId: 'm1' }],
})

const markdown = 'Here it is.\n\n> The watcher misses a read.\n>\n> Comment: Why twice?\n\n![shot.png](artifact:sha256:abc)'

describe('pasting a message copied from this app into the composer', () => {
  it('inserts the message’s words alone: its files and annotations come back as attachments and annotations', () => {
    const field = editor('')
    field.focus()
    paste(field, { [copiedMessageWebMime]: copied, 'text/plain': markdown, 'text/markdown': markdown })
    assert.strictEqual(field.value, 'Here it is.')
  })

  it('keeps the Markdown of a paste from any other app readable, references and all', () => {
    const field = editor('')
    field.focus()
    paste(field, { 'text/plain': markdown })
    assert.strictEqual(field.value, markdown)
  })

  it('leaves a copied message with no words with nothing to insert', () => {
    const field = editor('already typed')
    field.focus()
    paste(field, { [copiedMessageWebMime]: CopiedMessages.encode({ version: 1, text: '', files: [], quotes: [] }), 'text/plain': '' })
    assert.strictEqual(field.value, 'already typed')
  })
})
