// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'

/**
 * Owner 2026-12-18: Cmd+Z in the composer did not bring back an image or reference chip that Backspace removed. The field
 * redraws its references by rebuilding its DOM, which the browser's own Undo cannot step over, so the editor keeps its
 * own history of drafts.
 */

const editor = (value: string) => {
  defineComposerEditor()
  const field = document.createElement(ComposerEditor.tag)
  assert.instanceOf(field, ComposerEditor)
  document.body.replaceChildren(field)
  field.imageTokens = ['@Image1']
  field.value = value
  field.focus()
  return field
}

const chip = (field: ComposerEditor) => field.querySelector('[data-token="@Image1"]')

/** What a browser does when Backspace removes the chip whole: the node goes, and one `input` event says so. */
const backspaceChip = (field: ComposerEditor) => {
  chip(field)?.remove()
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
}

/** What a browser does when a key is typed at the end of the draft: the character lands in its last text node. */
const typeAtEnd = (field: ComposerEditor, text: string) => {
  const last = field.lastChild
  assert.instanceOf(last, Text)
  last.textContent = `${last.textContent}${text}`
  field.setSelectionRange(field.value.length, field.value.length)
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
}

const press = (field: ComposerEditor, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  field.dispatchEvent(event)
  return event
}

describe('the composer keeps its own Undo and Redo', () => {
  it('Cmd+Z brings back an image chip Backspace removed, and Cmd+Shift+Z removes it again', () => {
    const field = editor('see @Image1 now')
    backspaceChip(field)
    assert.strictEqual(field.value, 'see  now')
    assert.isTrue(press(field, { key: 'z', metaKey: true }).defaultPrevented)
    assert.strictEqual(field.value, 'see @Image1 now')
    assert.isNotNull(chip(field), 'the token comes back drawn as a chip')
    press(field, { key: 'z', metaKey: true, shiftKey: true })
    assert.strictEqual(field.value, 'see  now')
    assert.isNull(chip(field))
  })

  it('Cmd+Z brings back the image the tray’s × removed, then the words typed before it; Cmd+Shift+Z removes it again', () => {
    const field = editor('see @Image1 now')
    typeAtEnd(field, '!')
    field.setSelectionRange(16, 16)
    // What a draw after the × writes, in its order: the files left, the edit, the draft.
    field.imageTokens = []
    field.draftEdits = [{ from: 'see @Image1 now!', value: 'see now!' }]
    field.value = 'see now!'
    assert.deepStrictEqual([field.value, field.selectionStart], ['see now!', 8], 'the caret stays behind the same words')
    press(field, { key: 'z', metaKey: true })
    field.imageTokens = ['@Image1']
    assert.deepStrictEqual([field.value, field.selectionStart], ['see @Image1 now!', 16])
    assert.isNotNull(chip(field), 'the name comes back drawn as a chip')
    press(field, { key: 'z', metaKey: true, shiftKey: true })
    assert.strictEqual(field.value, 'see now!')
    press(field, { key: 'z', metaKey: true })
    press(field, { key: 'z', metaKey: true })
    assert.strictEqual(field.value, 'see @Image1 now', 'the words typed before the × are still there to take back')
  })

  it('a composer drawn again takes the draft as it is: the last × is no Undo step of a new field', () => {
    const field = editor('')
    field.draftEdits = [{ from: 'see @Image1 now', value: 'see now' }]
    field.value = 'see now'
    press(field, { key: 'z', metaKey: true })
    assert.strictEqual(field.value, 'see now')
  })

  it('the × gives the focus back to the field, so Cmd+Z reaches it', () => {
    const field = editor('see @Image1 now')
    field.blur()
    field.draftEdits = [{ from: 'see @Image1 now', value: 'see now' }]
    assert.strictEqual(document.activeElement, field)
  })

  it('a sent draft leaves the front of the field alone: the caret and Undo of the words typed after it stay', () => {
    const field = editor('')
    field.textContent = 'Hello'
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'o' }))
    typeAtEnd(field, 'n')
    typeAtEnd(field, 'e')
    field.setSelectionRange(6, 6)
    field.sentDrafts = { count: 1, texts: ['Hello'] }
    field.value = 'ne'
    assert.deepStrictEqual([field.value, field.selectionStart], ['ne', 1])
    press(field, { key: 'z', metaKey: true })
    assert.strictEqual(field.value, '', 'Undo takes the words back and never returns the sent draft')
    press(field, { key: 'z', metaKey: true })
    assert.strictEqual(field.value, '')
    field.value = 'Hello again'
    field.sentDrafts = { count: 1, texts: ['Hello'] }
    assert.strictEqual(field.value, 'Hello again', 'the sent draft is dropped once')
    field.sentDrafts = { count: 3, texts: ['Hello', 'Hello', ' ag'] }
    assert.strictEqual(field.value, 'ain', 'two sends it had not heard of go together, the one before them does not')
  })

  it('the browser’s own history input (a phone’s shake, the Edit menu) steps the same history', () => {
    const field = editor('see @Image1 now')
    backspaceChip(field)
    const undo = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'historyUndo' })
    field.dispatchEvent(undo)
    assert.isTrue(undo.defaultPrevented)
    assert.strictEqual(field.value, 'see @Image1 now')
    field.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'historyRedo' }))
    assert.strictEqual(field.value, 'see  now')
  })

  it('takes back a typed word in one step, and reports each step as the draft', () => {
    const field = editor('hi')
    typeAtEnd(field, ' ')
    typeAtEnd(field, 'y')
    typeAtEnd(field, 'o')
    const drafted: Array<string> = []
    field.addEventListener(ComposerEditor.drafted, event => {
      if (event instanceof CustomEvent) drafted.push(String(event.detail.value))
    })
    press(field, { key: 'z', ctrlKey: true })
    assert.strictEqual(field.value, 'hi ')
    press(field, { key: 'z', ctrlKey: true })
    assert.strictEqual(field.value, 'hi')
    press(field, { key: 'y', ctrlKey: true })
    assert.strictEqual(field.value, 'hi ')
    assert.deepStrictEqual(drafted, ['hi ', 'hi', 'hi '])
  })

  it('a new edit after Undo drops what Redo would have brought back', () => {
    const field = editor('see @Image1 now')
    backspaceChip(field)
    press(field, { key: 'z', metaKey: true })
    typeAtEnd(field, '!')
    press(field, { key: 'z', metaKey: true, shiftKey: true })
    assert.strictEqual(field.value, 'see @Image1 now!')
  })

  it('a draft written from outside (sent, recalled, another device) starts a new history', () => {
    const field = editor('one')
    typeAtEnd(field, ' two')
    field.value = ''
    press(field, { key: 'z', metaKey: true })
    assert.strictEqual(field.value, '')
  })
})
