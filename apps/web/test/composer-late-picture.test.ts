// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'
import { ThreadViewMessage, ThreadViewPart, openThread } from '@notrecode/threads/web/thread-view-part'

/**
 * 2026-12-24: a picture is read after its paste, and a person types on meanwhile. Its name went to the end of what they
 * had typed, and Cmd+Z no longer reached anything written before it.
 */

const picture = (name: string) => ({ name, mediaType: 'image/png', dataUrl: 'data:image/png;base64,AA==', size: 1 })
const file = (name: string, type = 'image/png') => new File(['a'], name, { type })

/** A thread's composer: the view's own reducer over the real field, each draw handed to it as the composer hands it. */
const composer = (draft: string) => {
  defineComposerEditor()
  const field = document.createElement(ComposerEditor.tag)
  assert.instanceOf(field, ComposerEditor)
  document.body.replaceChildren(field)
  let model = openThread(ThreadViewPart.init().model, 't1', 'Compare', undefined)
  const draw = () => {
    field.imageTokens = model.pending.flatMap(entry => (entry.imageRef === undefined ? [] : [entry.imageRef]))
    field.draftEdits = model.draftEdits ?? null
    field.value = model.draft
    field.draftCaret = model.draftCaret ?? null
  }
  const send = (message: ThreadViewMessage) => {
    model = ThreadViewPart.update(model, message).model
    draw()
  }
  field.addEventListener(ComposerEditor.drafted, () => send(ThreadViewMessage.ComposerTyped({ value: field.value })))
  const seen = () => ({ value: field.value, start: field.selectionStart, end: field.selectionEnd })
  /** Replaces a stretch of the draft with one edit, as a key or a cut does. */
  const edit = (start: number, end: number, text: string) => {
    const next = `${field.value.slice(0, start)}${text}${field.value.slice(end)}`
    field.placeDraft({ value: next, caret: start + text.length })
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: text === '' ? 'deleteContentBackward' : 'insertText', data: text }))
  }
  send(ThreadViewMessage.UpdatedDraft({ value: draft }))
  field.focus()
  field.setSelectionRange(draft.length, draft.length)
  return {
    field,
    edit,
    /** Types at the caret, one letter at a time. */
    type: (text: string) => {
      for (const letter of text) edit(field.selectionStart, field.selectionEnd, letter)
    },
    /** Pastes a file, and hands back what ends its read. */
    paste: (name: string, type?: string) => {
      send(ThreadViewMessage.GotFiles({ files: [file(name, type)] }))
      const read = model.reads
      const selection = seen()
      return () => {
        const items = [type === undefined ? picture(name) : { ...picture(name), mediaType: type }]
        const { end, value } = seen()
        send(ThreadViewMessage.AddedFiles({ read, items, tooLarge: [], unreadable: [], selection, caret: { value, start: end, end } }))
      }
    },
    /** Pastes several files at once, one read for all of them. */
    pasteAll: (names: ReadonlyArray<string>) => {
      const files = names.map(name => file(name))
      send(ThreadViewMessage.GotFiles({ files }))
      const read = model.reads
      const selection = seen()
      return {
        /** The × of a file still being read. */
        remove: (index: number) => {
          const removed = files[index]
          assert.isDefined(removed)
          if (removed !== undefined) send(ThreadViewMessage.RemovedArriving({ file: removed }))
        },
        landed: () => {
          const { end, value } = seen()
          send(
            ThreadViewMessage.AddedFiles({
              read,
              items: names.map(picture),
              sources: files,
              tooLarge: [],
              unreadable: [],
              selection,
              caret: { value, start: end, end },
            }),
          )
        },
      }
    },
    press: (shiftKey: boolean) => field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'z', metaKey: true, shiftKey })),
    pending: () => model.pending.map(entry => entry.name),
    trail: () => model.trail.length,
  }
}

describe('a pasted picture whose name enters the draft late', () => {
  it('stands where the caret was, with the caret after it, when nothing was typed', () => {
    const page = composer('Compare ')
    page.paste('a.png')()
    assert.strictEqual(page.field.value, 'Compare @Image1 ')
    assert.strictEqual(page.field.selectionStart, 'Compare @Image1 '.length)
  })

  it('stands at the place of the paste when the person typed on, and their caret stays with their words', () => {
    const page = composer('Compare ')
    const landed = page.paste('a.png')
    page.type('with that')
    landed()
    assert.strictEqual(page.field.value, 'Compare @Image1 with that')
    assert.strictEqual(page.field.selectionStart, page.field.value.length)
    page.type('!')
    assert.strictEqual(page.field.value, 'Compare @Image1 with that!')
  })

  it('follows its place when words are typed or deleted before it, and leaves the caret there', () => {
    const page = composer('Now compare ')
    const landed = page.paste('a.png')
    page.type('it')
    page.edit(0, 4, '')
    page.field.setSelectionRange(0, 0)
    page.type('Please ')
    landed()
    assert.strictEqual(page.field.value, 'Please compare @Image1 it')
    assert.strictEqual(page.field.selectionStart, 'Please '.length)
  })

  it('keeps its place when words right before or after it are deleted', () => {
    const page = composer('Compare this ')
    const landed = page.paste('a.png')
    page.type('with that')
    page.edit(13, 18, '')
    page.edit(8, 13, '')
    landed()
    assert.strictEqual(page.field.value, 'Compare @Image1 that')
  })

  it('goes to the caret when its place was deleted', () => {
    const page = composer('Compare ')
    const landed = page.paste('a.png')
    page.type('with that')
    page.edit(3, 12, '')
    page.field.setSelectionRange(3, 3)
    landed()
    assert.strictEqual(page.field.value, 'Com @Image1 that')
    assert.strictEqual(page.field.selectionStart, 'Com @Image1 '.length)
  })

  it('takes the place of the words selected at the paste, and none typed over them since', () => {
    const untouched = composer('Compare this with that')
    untouched.field.setSelectionRange(8, 12)
    untouched.paste('a.png')()
    assert.strictEqual(untouched.field.value, 'Compare @Image1 with that')
    const over = composer('Compare this')
    over.field.setSelectionRange(8, 12)
    const landed = over.paste('a.png')
    over.type('it')
    landed()
    assert.strictEqual(over.field.value, 'Compare @Image1 it')
  })

  it('keeps two pictures at their own places, whichever is read first', () => {
    const page = composer('Compare ')
    const first = page.paste('a.png')
    page.type('with ')
    const second = page.paste('b.png')
    page.type('please')
    second()
    assert.strictEqual(page.field.value, 'Compare with please', 'the later picture waits for the earlier one')
    first()
    assert.strictEqual(page.field.value, 'Compare @Image1 with @Image2 please')
    assert.deepStrictEqual(page.pending(), ['a.png', 'b.png'])
    assert.strictEqual(page.field.selectionStart, page.field.value.length)
  })

  it('keeps two pictures pasted at one place in their order', () => {
    for (const draft of ['Compare', 'Compare ']) {
      const page = composer(draft)
      const first = page.paste('a.png')
      const second = page.paste('b.png')
      first()
      page.type('now')
      second()
      assert.strictEqual(page.field.value, 'Compare @Image1 @Image2 now')
    }
  })

  it('names only the picture that was kept when the other was removed while both were read', () => {
    for (const [removed, kept] of [
      [0, 'b.png'],
      [1, 'a.png'],
    ] as const) {
      const page = composer('Compare ')
      const paste = page.pasteAll(['a.png', 'b.png'])
      page.type('with')
      paste.remove(removed)
      page.type(' that')
      paste.landed()
      assert.strictEqual(page.field.value, 'Compare @Image1 with that')
      assert.deepStrictEqual(page.pending(), [kept])
      assert.strictEqual(page.field.selectionStart, page.field.value.length)
      assert.strictEqual(page.trail(), 0)
    }
  })

  it('writes nothing when every pasted picture was removed while read', () => {
    const page = composer('Compare ')
    const paste = page.pasteAll(['a.png', 'b.png'])
    page.type('it')
    paste.remove(0)
    paste.remove(1)
    paste.landed()
    assert.strictEqual(page.field.value, 'Compare it')
    assert.deepStrictEqual(page.pending(), [])
    assert.strictEqual(page.trail(), 0)
  })

  it('writes nothing for a text file or a long paste, and keeps the words and Undo', () => {
    const page = composer('Read ')
    const landed = page.paste('pasted.txt', 'text/plain')
    page.type('it')
    landed()
    assert.strictEqual(page.field.value, 'Read it')
    assert.deepStrictEqual(page.pending(), ['pasted.txt'])
    page.press(false)
    assert.strictEqual(page.field.value, 'Read ')
    assert.deepStrictEqual(page.pending(), ['pasted.txt'])
  })

  it('forgets the drafts typed meanwhile once every file is read', () => {
    const page = composer('Compare ')
    const landed = page.paste('a.png')
    page.type('it')
    assert.strictEqual(page.trail(), 3)
    landed()
    assert.strictEqual(page.trail(), 0)
  })
})

describe('Cmd+Z after a pasted picture’s name entered the draft', () => {
  it('takes the picture back first, then the words typed before it; Cmd+Shift+Z brings both again', () => {
    const page = composer('Compare ')
    const landed = page.paste('a.png')
    page.type('it')
    landed()
    page.press(false)
    assert.strictEqual(page.field.value, 'Compare it')
    assert.strictEqual(page.field.selectionStart, 'Compare it'.length)
    assert.deepStrictEqual(page.pending(), [])
    page.press(false)
    assert.strictEqual(page.field.value, 'Compare ')
    page.press(true)
    page.press(true)
    assert.strictEqual(page.field.value, 'Compare @Image1 it')
    assert.deepStrictEqual(page.pending(), ['a.png'])
  })

  it('takes back two pictures that entered in one draw one at a time', () => {
    const page = composer('Compare ')
    const first = page.paste('a.png')
    const second = page.paste('b.png')
    second()
    first()
    assert.strictEqual(page.field.value, 'Compare @Image1 @Image2 ')
    page.press(false)
    assert.strictEqual(page.field.value, 'Compare @Image1 ')
    page.press(false)
    assert.strictEqual(page.field.value, 'Compare ')
  })
})
