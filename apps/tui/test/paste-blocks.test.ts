import { assert, describe, expect, it } from '@effect/vitest'
import type { Message, Thread } from '@notrecode/threads/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { makeRawDriver } from './harness.ts'

/** Long bracketed pastes as one collapsed block: click or Enter expands, clicking the header collapses, submit sends all. */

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

const base = (): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Paste the log', 5)],
  selected: 't1',
  messages: [message(1, 'What is in the log?')],
})

const pasted = Array.from({ length: 42 }, (_, index) => `line ${index + 1}`).join('\n')

const paste = (tui: ReturnType<typeof makeRawDriver>, text: string) => tui.bytes(`\u001b[200~${text}\u001b[201~`)

const click = (tui: ReturnType<typeof makeRawDriver>, cell: { readonly x: number; readonly y: number }) => {
  tui.bytes(`\u001b[<0;${cell.x + 1};${cell.y + 1}M`)
  tui.bytes(`\u001b[<0;${cell.x + 1};${cell.y + 1}m`)
}

describe('long paste blocks', () => {
  it('collapses a long paste, expands it on click, collapses it again, and sends the full text', () => {
    const tui = makeRawDriver(base())
    paste(tui, pasted)
    assert.strictEqual(tui.model.composer.text, '[pasted 42 lines]')
    assert.strictEqual(tui.model.pastes.length, 1)
    assert.isFalse(tui.model.pastes[0]?.expanded)
    assert.include(tui.screen, '▸ [pasted 42 lines]')

    click(tui, tui.find('[pasted 42 lines]'))
    assert.isTrue(tui.model.pastes[0]?.expanded)
    assert.include(tui.screen, '▾ [pasted 42 lines]')
    assert.include(tui.screen, 'line 1')
    assert.notInclude(tui.screen, 'line 42', 'the composer scrolls to its header, not the end of the paste')

    click(tui, tui.find('[pasted 42 lines]'))
    assert.isFalse(tui.model.pastes[0]?.expanded)
    assert.include(tui.screen, '▸ [pasted 42 lines]')

    tui.bytes('\r')
    assert.isTrue(tui.model.pastes[0]?.expanded, 'Enter on the collapsed block expands it')
    tui.bytes('\r')
    assert.deepInclude(tui.commands, { _tag: 'SendAndRun', thread: 't1', text: pasted, agent: null, model: null })
    assert.strictEqual(tui.model.composer.text, '')
    assert.deepStrictEqual(tui.model.pastes, [])
  })

  it('keeps a short paste inline instead of collapsing it', () => {
    const tui = makeRawDriver(base())
    paste(tui, 'one\ntwo')
    assert.strictEqual(tui.model.composer.text, 'one\ntwo')
    assert.deepStrictEqual(tui.model.pastes, [])
  })

  it('an edit that removes the marker drops its block', () => {
    const tui = makeRawDriver(base())
    paste(tui, pasted)
    for (let index = 0; index < '[pasted 42 lines]'.length; index++) tui.bytes('\u007f')
    assert.strictEqual(tui.model.composer.text, '')
    assert.deepStrictEqual(tui.model.pastes, [])
  })

  it('a slash command still runs once the block is gone', () => {
    const tui = makeRawDriver(base())
    paste(tui, pasted)
    tui.bytes('\u0015')
    for (const character of '/help') tui.bytes(character)
    assert.strictEqual(tui.model.composer.text, '/help')
    assert.deepStrictEqual(tui.model.pastes, [], 'ctrl+u removed the marker, so the block goes with it')
    tui.bytes('\r')
    assert.include(tui.screen, '─ keys ·', 'the slash list offered /help, and enter opened the keys')
    assert.notInclude(tui.screen, '▸ [pasted')
  })

  it('80x24 snapshots of the collapsed and expanded block', async () => {
    const tui = makeRawDriver(base())
    paste(tui, pasted)
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/paste-collapsed-80x24.txt')
    click(tui, tui.find('[pasted 42 lines]'))
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/paste-expanded-80x24.txt')
  })
})
