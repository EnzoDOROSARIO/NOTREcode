import { assert, describe, expect, it } from '@effect/vitest'
import type { Message, ParticipantRef, Thread } from '@notrecode/threads/contracts'
import { makeInputDecoder } from '../src/input/keys.ts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { Text } from '../src/render/text.ts'
import { charInput, keyInput, makeRawDriver } from './harness.ts'

/**
 * The prompts a thread sent are the composer's history (VISION 276): Up on the first line walks them newest first, Down on
 * the last line comes back, and `Ctrl+R` searches them. The history is the thread's own messages, so a prompt another
 * participant sent is never recalled, and the unsent draft survives the walk. (`plans/work/tui-prompt-history.v2026-11-29.md`.)
 */

const human: ParticipantRef = { id: 'local', kind: 'human', installation: null }
const other: ParticipantRef = { id: 'pair', kind: 'human', installation: null }
const agent: ParticipantRef = { id: 'agent', kind: 'agent', installation: null }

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

const message = (id: string, seq: number, text: string, author: ParticipantRef = human, threadId = 't1'): Message => ({
  id,
  thread: threadId,
  seq,
  parts: [{ _tag: 'Text', text }],
  author,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

/** A thread that sent `one` and `two`, with the agent's answer between them, as `messages.list` answers it. */
const sent = [message('m1', 1, 'one'), message('m2', 2, 'An answer.', agent), message('m3', 3, 'two')]

const base = (change: Partial<Model> = {}, size = { width: 80, height: 24 }): Model => ({
  ...TuiModel.initial({ ...size, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Debug the watcher'), thread('t2', 'Port the inbox')],
  selected: 't1',
  messages: sent,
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
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
    open: (id: string | null) => tui.send({ _tag: 'ThreadSelect', id }),
  }
}

describe('the composer prompt history', () => {
  it('walks the prompts this thread sent, newest first, and gives the unsent draft back', () => {
    const tui = drive(base())
    tui.type('dr')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'two', 'up on the first line recalls the newest prompt')
    assert.strictEqual(tui.model.composer.caret, 'two'.length, 'the caret sits after the recalled prompt')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'one')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'one', 'the oldest prompt is the end of the walk')
    tui.press('down', 'down')
    assert.strictEqual(tui.model.composer.text, 'dr', 'down past the newest prompt restores the draft')
    assert.strictEqual(tui.model.composer.caret, 'dr'.length)
  })

  it('moves the caret inside a multi-line draft instead of walking the history', () => {
    const text = 'keep this line\nand this one'
    const tui = drive(base({ composer: { text, caret: text.length } }))
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, text, 'up on the last line of a draft recalls nothing')
    assert.strictEqual(tui.model.composer.caret, 12, 'the caret moves to the line above, at the column it held')
    tui.press('down')
    assert.strictEqual(tui.model.composer.caret, text.length)
  })

  it('Escape ends a walk and gives back the exact draft it started from', () => {
    const tui = drive(base({ composer: { text: 'half a thought', caret: 4 } }))
    tui.press('up', 'up')
    assert.strictEqual(tui.model.composer.text, 'one')
    tui.press('escape')
    assert.deepStrictEqual(tui.model.composer, { text: 'half a thought', caret: 4 }, 'the scratch draft and its caret come back')
    assert.strictEqual(tui.model.drafts.walk, undefined, 'the walk is over')
    tui.press('escape')
    assert.strictEqual(tui.model.composer.text, 'half a thought', 'a second Esc with no walk leaves the draft alone')
  })

  it('moves through a recalled multi-line prompt and walks on only from its first or last line', () => {
    const tui = drive(base({ messages: [message('m1', 1, 'one'), message('m2', 2, 'line a\nline b')] }))
    tui.type('dr')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'line a\nline b')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'line a\nline b', 'up from the last line moves the caret into the prompt')
    assert.strictEqual(tui.model.composer.caret, 'line a'.length)
    tui.press('down')
    assert.strictEqual(tui.model.composer.text, 'line a\nline b', 'down from the first line moves the caret, it does not walk')
    tui.press('up', 'up')
    assert.strictEqual(tui.model.composer.text, 'one', 'up on the first line walks on')
    tui.press('down')
    assert.strictEqual(tui.model.composer.text, 'line a\nline b')
    tui.press('down')
    assert.strictEqual(tui.model.composer.text, 'dr', 'down on the last line walks forward, back to the draft')
  })

  it('walks from the first line of a multi-line draft and gives that draft back', () => {
    const text = 'keep this line\nand this one'
    const tui = drive(base({ composer: { text, caret: 0 } }))
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'two', 'up on the first line recalls, as it does on a one-line draft')
    tui.press('down')
    assert.deepStrictEqual(tui.model.composer, { text, caret: 0 })
  })

  it('draws a recalled multi-line prompt at 80x24 and 120x40', async () => {
    for (const size of [
      { width: 80, height: 24 },
      { width: 120, height: 40 },
    ]) {
      const tui = drive(base({ messages: [message('m1', 1, 'one'), message('m2', 2, 'Fix the watcher test:\nkeep the retry, drop the sleep')] }, size))
      tui.type('dr')
      tui.press('up', 'up')
      await expect(tui.screen).toMatchFileSnapshot(`./__screens__/flow-prompt-history-multiline-${size.width}x${size.height}.txt`)
    }
  })

  it('never recalls a prompt another participant sent', () => {
    const tui = drive(base({ messages: [message('m1', 1, 'mine'), message('m2', 2, 'theirs', other), message('m3', 3, 'an answer', agent)] }))
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'mine')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'mine', 'the walk holds this person’s own prompts only')
  })

  it('drops the walk when the thread changes: history belongs to the thread it was sent in', () => {
    const tui = drive(base())
    tui.type('dr')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'two')
    tui.open('t2')
    assert.strictEqual(tui.model.composer.text, '', 'the other thread starts with nothing typed')
    tui.press('down')
    assert.strictEqual(tui.model.composer.text, '', 'no walk survives the switch')
    assert.strictEqual(tui.model.drafts.walk, undefined, 'the draft the walk started from is not held either')
  })

  it('typing after a recall keeps what was typed and ends the walk', () => {
    const tui = drive(base())
    tui.press('up')
    tui.type('!')
    assert.strictEqual(tui.model.composer.text, 'two!')
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'two', 'a new walk starts from the edited draft')
    tui.press('down')
    assert.strictEqual(tui.model.composer.text, 'two!', 'the edited text is the draft it comes back to')
  })

  it('Ctrl+R searches the prompts, Enter puts the match in the composer', () => {
    const tui = drive(base())
    tui.type('dr')
    tui.press('ctrl+r')
    tui.type('on')
    assert.strictEqual(tui.model.composer.text, 'dr', 'the search types nothing into the composer')
    assert.include(tui.model.notice, 'one', 'the status line shows the match')
    tui.press('return')
    assert.strictEqual(tui.model.composer.text, 'one')
    assert.strictEqual(tui.model.notice, '', 'the search closes once it handed the prompt over')
  })

  it('Escape leaves the search and keeps the draft it started from', () => {
    const tui = drive(base())
    tui.type('dr')
    tui.press('ctrl+r')
    tui.type('one')
    tui.press('escape')
    assert.strictEqual(tui.model.composer.text, 'dr', 'the draft the search started from is still there')
    tui.type('x')
    assert.strictEqual(tui.model.composer.text, 'drx', 'the keys type normally again')
  })

  it('a fuzzy query finds a prompt the palette matcher would rank', () => {
    const tui = drive(base())
    tui.press('ctrl+r')
    tui.type('wo')
    tui.press('return')
    assert.strictEqual(tui.model.composer.text, 'two', 'a subsequence match recalls the prompt')
  })

  it('says so when the thread has sent no prompt, and offers the way forward', () => {
    const tui = drive(base({ messages: [] }))
    tui.press('up')
    assert.strictEqual(tui.model.composer.text, '', 'nothing to recall')
    tui.press('ctrl+r')
    assert.include(tui.model.notice, 'send one', 'the status line names the next step')
  })

  it('keeps the newest 200 prompts and no more', () => {
    const many = Array.from({ length: 250 }, (_, index) => message(`m${index}`, index + 1, `prompt ${index}`))
    const tui = drive(base({ messages: many }))
    for (let press = 0; press < 205; press++) tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'prompt 50', 'the oldest prompt the history holds is the 200th newest')
    for (let press = 0; press < 5; press++) tui.press('up')
    assert.strictEqual(tui.model.composer.text, 'prompt 50', 'the walk stops at the bound rather than growing a store')
  })

  it('draws the walk and the search at 80x24', async () => {
    const tui = drive(base())
    tui.type('dr')
    tui.press('up')
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/flow-prompt-history-walk-80x24.txt')
    tui.press('ctrl+r')
    tui.type('on')
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/flow-prompt-history-search-80x24.txt')
  })

  it('draws the walk and the search at 120x40', async () => {
    const tui = drive(base({}, { width: 120, height: 40 }))
    tui.type('dr')
    tui.press('up')
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/flow-prompt-history-walk-120x40.txt')
    tui.press('ctrl+r')
    tui.type('on')
    await expect(tui.screen).toMatchFileSnapshot('./__screens__/flow-prompt-history-search-120x40.txt')
  })
})
