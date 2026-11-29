import { assert, describe, it } from '@effect/vitest'
import type { Message, Thread } from '@maocode/threads/contracts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { Text } from '../src/render/text.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { charInput, keyInput, makeRawDriver } from './harness.ts'

/**
 * Unsent text belongs to the thread it was typed in: switching threads keeps each draft where it was, with its caret and
 * its pasted blocks, and a sent draft never comes back. (Chunk H1 of `plans/work/tui-ux.v2026-11-27.md`.)
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const thread = (id: string, title: string): Thread => ({
  id,
  title,
  project: null,
  createdBy: human,
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const message = (id: string, threadId: string, text: string): Message => ({
  id,
  thread: threadId,
  seq: 1,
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
  threads: [thread('t1', 'Fix the flaky watcher test'), thread('t2', 'Port the inbox to the TUI')],
  selected: 't1',
  messages: [message('m1', 't1', 'a message')],
  ...change,
})

const drive = (start: Model) => {
  const tui = makeRawDriver(start)
  const decode = makeInputDecoder()
  const feed = (inputs: ReadonlyArray<Parameters<typeof decode>[0]>) => {
    for (const input of inputs) for (const event of decode(input)) tui.send({ _tag: 'Input', event })
  }
  return {
    get model() {
      return tui.model
    },
    get screen() {
      return tui.screen
    },
    send: tui.send,
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
    open: (id: string | null) => tui.send({ _tag: 'ThreadSelect', id }),
  }
}

describe('per-thread drafts', () => {
  it('keeps each thread its own unsent text, with the caret where it was left', () => {
    const tui = drive(base())
    tui.type('first thread thought')
    tui.open('t2')
    assert.strictEqual(tui.model.composer.text, '', 'the other thread starts with nothing typed')
    tui.type('second thread thought')
    tui.open('t1')
    assert.strictEqual(tui.model.composer.text, 'first thread thought', 'the first thread gets its own draft back')
    assert.strictEqual(tui.model.composer.caret, 'first thread thought'.length)
    tui.open('t2')
    assert.strictEqual(tui.model.composer.text, 'second thread thought')
  })

  it('gives the new-thread slot its own draft, and leaves text typed there alone', () => {
    const tui = drive(base())
    tui.type('a thought for a new thread')
    tui.open(null)
    assert.strictEqual(tui.model.composer.text, '', 'a new thread starts empty')
    tui.type('something else')
    tui.open('t1')
    assert.strictEqual(tui.model.composer.text, 'a thought for a new thread')
    tui.open(null)
    assert.strictEqual(tui.model.composer.text, 'something else', 'the new-thread slot is a slot of its own')
  })

  it('brings back a collapsed paste with the draft that holds its marker', () => {
    const pasted = 'line one\nline two\nline three\nline four'
    const tui = drive(
      base({ pastes: [{ marker: '[paste 1: 4 lines]', text: pasted, expanded: false }], composer: { text: 'see [paste 1: 4 lines]', caret: 22 } }),
    )
    tui.open('t2')
    assert.strictEqual(tui.model.composer.text, '')
    assert.deepStrictEqual(tui.model.pastes, [], 'the pastes travel with their draft, not with the session')
    tui.open('t1')
    assert.strictEqual(tui.model.composer.text, 'see [paste 1: 4 lines]')
    assert.strictEqual(tui.model.pastes[0]?.text, pasted, 'the block comes back, so the marker still stands for it')
  })

  it('a sent draft does not come back', () => {
    const tui = drive(base())
    tui.type('this one is sent')
    tui.press('return')
    assert.strictEqual(tui.model.composer.text, '')
    tui.open('t2')
    tui.open('t1')
    assert.strictEqual(tui.model.composer.text, '', 'nothing unsent was left behind to restore')
  })

  it('keeps the store bounded: the oldest thread left out of the window loses its draft', () => {
    const threads = Array.from({ length: 25 }, (_, index) => thread(`t${index}`, `Thread ${index}`))
    const tui = drive(base({ threads }))
    tui.type('the oldest draft')
    for (let index = 1; index < 23; index++) {
      tui.open(`t${index}`)
      tui.type(`draft ${index}`)
    }
    tui.open('t0')
    assert.strictEqual(tui.model.composer.text, '', '23 threads of drafts keep the newest twenty')
    tui.open('t22')
    assert.strictEqual(tui.model.composer.text, 'draft 22', 'the recent ones are still there')
  })

  it('typing after a switch stays in the thread it was typed in', () => {
    const tui = drive(base())
    tui.type('for one')
    tui.open('t2')
    tui.type('for two')
    assert.strictEqual(tui.model.composer.text, 'for two')
    assert.strictEqual(tui.model.threads.length, 2)
    tui.open('t1')
    assert.notInclude(tui.model.composer.text, 'for two')
  })
})
