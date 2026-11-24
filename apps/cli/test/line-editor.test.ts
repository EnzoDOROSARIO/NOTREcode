import { assert, describe, it } from '@effect/vitest'
import { type EditorKey, type EditorState, lineEditor } from '../src/line-editor.ts'

const { empty: emptyEditor, step: editorStep, complete: completeWith, render: renderLine } = lineEditor

const key = (name: string, options: Partial<EditorKey> = {}): EditorKey => ({ input: undefined, name, ctrl: false, meta: false, ...options })
const typed = (text: string): EditorKey => ({ input: text, name: text, ctrl: false, meta: false })

const press = (state: EditorState, ...keys: ReadonlyArray<EditorKey>) =>
  keys.reduce<{ state: EditorState; actions: Array<string> }>(
    (current, next) => {
      const step = editorStep(current.state, next)
      return { state: step.state, actions: [...current.actions, step.action._tag] }
    },
    { state, actions: [] },
  )

describe('line editor', () => {
  it('types, moves the cursor, deletes and submits; the line joins the history', () => {
    const result = press(emptyEditor([]), typed('helo'), key('left'), typed('l'), key('end'), typed('!'), key('return'))
    assert.strictEqual(result.actions.at(-1), 'Submit')
    assert.deepStrictEqual(result.state.history, ['hello!'])
    assert.strictEqual(result.state.buffer, '')
    const erased = press(emptyEditor([]), typed('abc'), key('backspace'), key('home'), key('delete'))
    assert.strictEqual(erased.state.buffer, 'b')
  })

  it('up and down browse the history and come back to the draft', () => {
    const start = press(emptyEditor(['first', 'second']), typed('draft'))
    const up = press(start.state, key('up'))
    assert.strictEqual(up.state.buffer, 'second')
    const upTwice = press(up.state, key('up'), key('up'))
    assert.strictEqual(upTwice.state.buffer, 'first')
    const back = press(upTwice.state, key('down'), key('down'))
    assert.strictEqual(back.state.buffer, 'draft')
  })

  it('Ctrl-C clears a line, then arms and leaves on an empty one; Ctrl-D leaves on an empty line only', () => {
    const cleared = press(emptyEditor([]), typed('half'), key('c', { ctrl: true }))
    assert.strictEqual(cleared.state.buffer, '')
    assert.deepStrictEqual(cleared.actions.at(-1), 'Redraw')
    const twice = press(cleared.state, key('c', { ctrl: true }), key('c', { ctrl: true }))
    assert.deepStrictEqual(twice.actions, ['ArmExit', 'Exit'])
    const typedAgain = press(cleared.state, key('c', { ctrl: true }), typed('x'), key('c', { ctrl: true }))
    assert.deepStrictEqual(typedAgain.actions, ['ArmExit', 'Redraw', 'Redraw'], 'typing disarms the exit')
    assert.deepStrictEqual(press(emptyEditor([]), key('d', { ctrl: true })).actions, ['Exit'])
    assert.deepStrictEqual(press(emptyEditor([]), typed('x'), key('d', { ctrl: true })).actions, ['Redraw', 'None'])
  })

  it('tab completes to the longest common prefix, and a unique match with a space', () => {
    const partial = completeWith(press(emptyEditor([]), typed('/ap')).state, ['/approve', '/agent', '/apply'])
    assert.strictEqual(partial.buffer, '/app')
    const unique = completeWith(press(emptyEditor([]), typed('/appr')).state, ['/approve', '/agent'])
    assert.strictEqual(unique.buffer, '/approve ')
    const common = completeWith(press(emptyEditor([]), typed('/a')).state, ['/approve', '/agent'])
    assert.strictEqual(common.buffer, '/a')
  })

  it('renders the line and puts the cursor back where it was', () => {
    const state = press(emptyEditor([]), typed('abc'), key('left'), key('left')).state
    assert.strictEqual(renderLine('> ', state), '\r\u001b[2K> abc\u001b[2D')
  })
})
