import { assert, describe, expect, it } from '@effect/vitest'
import type { Message, Thread } from '@notrecode/threads/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { makeRawDriver } from './harness.ts'

/**
 * The composer's selection and its paste chips: a shift selection typing replaces, ctrl+a for the whole draft, and a
 * chip deleted as one token. Nothing here sends, and nothing submits a paste (VISION §10.37).
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const thread = (id: string, title: string, updatedAt: number): Thread => ({
  id,
  title,
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const message = (seq: number, text: string): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: human,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const base = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Select the draft', 5)],
  selected: 't1',
  messages: [message(1, 'Which lines matter?')],
  ...change,
})

const withComposer = (text: string, caret = text.length, change: Partial<Model> = {}) => base({ composer: { text, caret }, ...change })

const pasted = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n')

const chip = '[pasted 40 lines]'

const paste = (tui: ReturnType<typeof makeRawDriver>, text: string) => tui.bytes(`\u001b[200~${text}\u001b[201~`)

const click = (tui: ReturnType<typeof makeRawDriver>, cell: { readonly x: number; readonly y: number }) => {
  tui.bytes(`\u001b[<0;${cell.x + 1};${cell.y + 1}M`)
  tui.bytes(`\u001b[<0;${cell.x + 1};${cell.y + 1}m`)
}

const sends = (tui: ReturnType<typeof makeRawDriver>) => tui.commands.filter(command => command._tag === 'SendAndRun')

describe('composer selection', () => {
  it('replaces a shift selection when a character is typed over it', () => {
    const tui = makeRawDriver(withComposer('abc'))
    tui.bytes('\u001b[1;2D')
    tui.bytes('\u001b[1;2D')
    assert.strictEqual(tui.model.composer.caret, 1, 'two cells left, with the anchor behind')
    assert.strictEqual(tui.model.composer.anchor, 3)
    tui.bytes('X')
    assert.strictEqual(tui.model.composer.text, 'aX')
    assert.isUndefined(tui.model.composer.anchor, 'the selection is gone once it is replaced')
    assert.deepStrictEqual(sends(tui), [], 'editing never sends')
  })

  it('selects the whole draft with ctrl+a, which typing, backspace and ctrl+k all replace', () => {
    const typed = makeRawDriver(withComposer('alpha beta'))
    typed.bytes('\u0001')
    assert.strictEqual(typed.model.composer.anchor, 10, 'the anchor is the far end of the draft')
    assert.strictEqual(typed.model.composer.caret, 0)
    typed.bytes('X')
    assert.strictEqual(typed.model.composer.text, 'X', 'typing replaces the whole selection')

    const erased = makeRawDriver(withComposer('alpha beta'))
    erased.bytes('\u0001')
    erased.bytes('\u007f')
    assert.strictEqual(erased.model.composer.text, '', 'backspace deletes the whole selection')

    const lines = makeRawDriver(withComposer('alpha\nbeta'))
    lines.bytes('\u0001')
    lines.bytes('\u000b')
    assert.strictEqual(lines.model.composer.text, '', 'ctrl+k deletes the selection, not just the line under the caret')
    assert.deepStrictEqual(sends(lines), [], 'ctrl+a never sends')
  })

  it('deletes a paste chip whole, one key at a time, and keeps the text around it', () => {
    const back = makeRawDriver(base())
    paste(back, pasted)
    back.bytes('tail')
    assert.strictEqual(back.model.composer.text, `${chip}tail`)
    back.bytes('\u007f')
    assert.strictEqual(back.model.composer.text, `${chip}tai`, 'a backspace after the chip edits the text after it')
    assert.strictEqual(back.model.pastes.length, 1)
    back.bytes('\u007f\u007f\u007f')
    assert.strictEqual(back.model.composer.text, chip)
    back.bytes('\u007f')
    assert.strictEqual(back.model.composer.text, '', 'the chip goes as one token, not one character at a time')
    assert.deepStrictEqual(back.model.pastes, [], 'the paste goes with its chip')
    assert.deepStrictEqual(sends(back), [], 'deleting a chip never sends')

    const forward = makeRawDriver(base())
    paste(forward, pasted)
    forward.bytes('\u0001')
    forward.bytes('\u001b[3~')
    assert.strictEqual(forward.model.composer.text, '', 'delete at the chip start removes the whole chip')
    assert.deepStrictEqual(forward.model.pastes, [])
  })

  it('replaces a chip a selection covers, and sends the paste only on Enter', () => {
    const tui = makeRawDriver(base())
    paste(tui, pasted)
    tui.bytes('\u0001')
    assert.strictEqual(tui.model.composer.anchor, chip.length)
    tui.bytes('summarise this log')
    assert.strictEqual(tui.model.composer.text, 'summarise this log', 'typing over the chip removes the paste it stood for')
    assert.deepStrictEqual(tui.model.pastes, [])
    assert.deepStrictEqual(sends(tui), [], 'a paste never submits on its own')
    tui.bytes('\r')
    assert.deepStrictEqual(sends(tui), [{ _tag: 'SendAndRun', thread: 't1', text: 'summarise this log', agent: null, model: null }])
  })

  it('80x24 and 120x40 frames of a chip in a draft and of the block it expands to', async () => {
    const narrow = makeRawDriver(base())
    paste(narrow, pasted)
    narrow.bytes(' summarise this')
    await expect(narrow.screen).toMatchFileSnapshot('./__screens__/composer-selection-chip-80x24.txt')

    const wide = makeRawDriver({
      ...TuiModel.initial({ width: 120, height: 40, channel: 'local' }),
      connection: 'ready',
      me: 'local',
      threads: [thread('t1', 'Select the draft', 5)],
      selected: 't1',
      messages: [message(1, 'Which lines matter?')],
    })
    paste(wide, pasted)
    click(wide, wide.find(chip))
    assert.isTrue(wide.model.pastes[0]?.expanded)
    await expect(wide.screen).toMatchFileSnapshot('./__screens__/composer-selection-expanded-120x40.txt')
  })
})
