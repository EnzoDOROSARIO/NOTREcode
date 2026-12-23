import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { TuiModel, type Model } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Timeline } from '../src/app/timeline.ts'

/**
 * A thread that moves (a message lands, a call settles, the selection steps) wraps only the rows that changed. A row kept
 * is the same object, so these count kept rows by identity instead of timing a frame. A copy of the theme is a new one to
 * the cache, so it draws everything from nothing: what the kept rows must be equal to.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }
const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }
const width = 60

const message = (seq: number, author: 'human' | 'agent', parts: Message['parts']): Message => ({
  id: `m${String(seq)}`,
  thread: 't1',
  seq,
  parts,
  author: author === 'human' ? human : agent,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const said = (seq: number, text: string): Message => message(seq, seq % 2 === 1 ? 'human' : 'agent', [{ _tag: 'Text', text }])

const conversation = Array.from({ length: 10 }, (_, index) => said(index + 1, `row ${String(index + 1)}.`))

/** One model every test starts from: as in the running app, a field nobody changed stays the same object. */
const blank = TuiModel.initial({ width: 80, height: 24, channel: 'local' })

const base = (change: Partial<Model> = {}): Model => ({
  ...blank,
  connection: 'ready',
  me: 'local',
  selected: 't1',
  messages: conversation,
  ...change,
})

const rowsOf = (model: Model) => Timeline.of(model, width, darkTheme).rows
const fresh = (model: Model) => Timeline.of(model, width, { ...darkTheme }).rows
const textOf = (rows: ReturnType<typeof rowsOf>) => rows.map(row => row.spans.map(span => span.text).join(''))
/** The items with a row in `after` that `before` did not already hold. */
const redrawn = (before: ReturnType<typeof rowsOf>, after: ReturnType<typeof rowsOf>) => {
  const held = new Set(before)
  return [...new Set(after.flatMap(row => (held.has(row) || row.item === undefined ? [] : [row.item])))]
}

describe('timeline rows kept between frames', () => {
  it('moving the selection redraws the item left and the item reached', () => {
    const at = (selected: number) => {
      const model = base({ focus: 'timeline' })
      return { ...model, timeline: { ...model.timeline, selected } }
    }
    const before = rowsOf(at(4))
    const after = rowsOf(at(5))
    assert.deepStrictEqual(redrawn(before, after), [4, 5])
    assert.deepStrictEqual(after, fresh(at(5)))
  })

  it('a message that lands wraps only its own rows', () => {
    const before = rowsOf(base())
    const longer = base({ messages: [...conversation, said(11, 'row 11.')] })
    const after = rowsOf(longer)
    assert.deepStrictEqual(redrawn(before, after), [10])
    assert.deepStrictEqual(after, fresh(longer))
  })

  it('a call that settles redraws its own row', () => {
    const messages = [...conversation, message(11, 'agent', [{ _tag: 'ToolCall', callId: 'c1', tool: 'fs.read', input: { path: 'README.md' } }])]
    const before = rowsOf(base({ messages, toolStatus: { c1: 'running' } }))
    const settled = base({ messages, toolStatus: { c1: 'done' } })
    const after = rowsOf(settled)
    assert.deepStrictEqual(redrawn(before, after), [10])
    assert.deepStrictEqual(after, fresh(settled))
  })

  it('an answer that changes redraws the repeat below it', () => {
    const answers = (first: string) => base({ messages: [said(1, 'Hi'), said(2, first), message(3, 'agent', [{ _tag: 'Text', text: 'Same.' }])] })
    assert.isTrue(textOf(rowsOf(answers('Same.'))).some(row => row.includes('the same answer as above')))
    const after = rowsOf(answers('Other.'))
    assert.isFalse(textOf(after).some(row => row.includes('the same answer as above')))
    assert.deepStrictEqual(after, fresh(answers('Other.')))
  })

  it('an open find bar reads the same rows on the next frame, drawn frame in between', () => {
    const messages = [
      ...conversation,
      message(11, 'agent', [
        { _tag: 'ToolCall', callId: 'c1', tool: 'fs.read', input: { path: 'README.md' } },
        { _tag: 'ToolResult', callId: 'c1', output: 'the needle', isError: false },
      ]),
    ]
    const model = base({ messages })
    const first = Timeline.searchable(model, width, darkTheme).rows
    const folded = rowsOf(model)
    const second = Timeline.searchable(model, width, darkTheme).rows
    assert.isTrue(textOf(second).some(row => row.includes('the needle')))
    assert.isFalse(
      textOf(folded).some(row => row.includes('the needle')),
      'the frame keeps the fold',
    )
    assert.deepStrictEqual(redrawn(first, second), [])
  })

  it('focusing a waiting card changes the keys it offers', () => {
    const pending = { runId: 'r1', key: 'k', reason: 'fs.edit changes the workspace.', request: null }
    const keys = (focus: Model['focus']) => textOf(rowsOf(base({ pending, focus }))).at(-1)
    assert.include(keys('composer'), 'tab to answer')
    assert.include(keys('card'), '[a] approve')
  })
})
