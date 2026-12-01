import { assert, describe, it } from '@effect/vitest'
import type { Message, Thread } from '@maocode/threads/contracts'
import * as Terminal from 'effect/Terminal'
import { Colors } from '../src/render/style.ts'
import { Text } from '../src/render/text.ts'
import type { Model } from '../src/app/model.ts'
import { TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { makeInputDecoder } from '../src/input/keys.ts'
import { type FindRow, TranscriptFind } from '../src/app/transcript-find.ts'
import { charInput, keyInput, makeRawDriver } from './harness.ts'

/**
 * Find inside this thread: `/` in the transcript opens one literal, case-insensitive query over the rows the frame
 * draws, Enter and the arrows walk the matches, every match is highlighted without hiding a row, and Esc puts the
 * reading place, the focus and the draft back exactly where they were. (Chunk G of `plans/work/tui-ux.v2026-11-27.md`.)
 */

const human = { id: 'local', kind: 'human' as const, installation: null }
const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }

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

const message = (seq: number, author: 'human' | 'agent', text: string): Message => ({
  id: 'm' + String(seq),
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: author === 'human' ? human : agent,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

/** Rows a query can tell apart: `row 3.` never matches `row 30.`, so a count is a count. */
const conversation = (count: number): ReadonlyArray<Message> =>
  Array.from({ length: count }, (_, index) => message(index + 1, index % 2 === 0 ? 'human' : 'agent', `row ${index + 1}.`))

/** A tool call whose loaded answer holds `needle`: the payload is drawn only once the fold is open. */
const toolMessage = (seq: number, callId: string, needle: string): Message => ({
  ...message(seq, 'agent', ''),
  parts: [
    { _tag: 'ToolCall', callId, tool: 'fs.read', input: { path: 'README.md' } },
    { _tag: 'ToolResult', callId, output: `the ${needle} is in the output`, isError: false },
  ],
})

const base = (change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Fix the flaky watcher test', 5), thread('t2', 'Port the inbox to the TUI', 4)],
  selected: 't1',
  messages: conversation(30),
  ...change,
})

/** The TUI's loop without a terminal: the real decoder, `step` and the view, so a key finds what the frame draws. */
const drive = (start: Model) => {
  const tui = makeRawDriver(start)
  const decode = makeInputDecoder()
  const feed = (inputs: ReadonlyArray<Terminal.UserInput>) => {
    for (const input of inputs) for (const event of decode(input)) tui.send({ _tag: 'Input', event })
  }
  return {
    get model() {
      return tui.model
    },
    get frame() {
      return tui.frame
    },
    get screen() {
      return tui.screen
    },
    send: tui.send,
    find: tui.find,
    press: (...ids: ReadonlyArray<string>) => feed(ids.map(keyInput)),
    type: (text: string) => feed(Text.graphemes(text).map(charInput)),
    /** The style key of the cell at `x, y`, which is how a frame proves what is highlighted. */
    styleAt: (x: number, y: number) => Colors.key(tui.frame.screen.styles[y * tui.frame.screen.width + x] ?? {}),
  }
}

/** The transcript's keys: Tab reaches it from the composer, and `/` opens the find bar there. */
const transcript = (change: Partial<Model> = {}) => {
  const tui = drive(base({ focus: 'timeline', ...change }))
  return tui
}

describe('find inside this thread', () => {
  it('finds a literal query in the drawn rows and hides none of them', () => {
    const tui = transcript()
    tui.type('/')
    tui.type('row 25.')
    assert.strictEqual(tui.model.find.searching, true, 'the find bar takes the keys')
    assert.include(tui.screen, '/ row 25.', 'the bar shows the query')
    assert.include(tui.screen, '1/1', 'one row of the loaded thread holds it')
    assert.include(tui.screen, 'row 28.', 'a row the query misses is still drawn: find never filters')
  })

  it('walks the matches with Enter and the arrows, wrapping at both ends', () => {
    const tui = transcript({ messages: [message(1, 'human', 'alpha here'), message(2, 'agent', 'alpha there'), message(3, 'human', 'nothing')] })
    tui.type('/')
    tui.type('alpha')
    assert.include(tui.screen, '1/2', 'two rows hold the query, and nothing else does')
    tui.press('return')
    assert.include(tui.screen, '2/2')
    tui.press('return')
    assert.include(tui.screen, '1/2', 'past the last match is the first one again')
    tui.press('up')
    assert.include(tui.screen, '2/2', 'up from the first match is the last one')
    tui.press('down')
    assert.include(tui.screen, '1/2')
  })

  it('brings a match above the window onto the screen, keeping the newest row drawn', () => {
    const tui = transcript()
    assert.notInclude(tui.screen, 'row 3.', 'the tail of a long thread does not draw the first rows')
    tui.type('/')
    tui.type('row 3.')
    assert.include(tui.screen, 'row 3.', 'the current match is brought into the window')
    assert.include(tui.screen, '1/1')
  })

  it('highlights every match and marks the current one differently', () => {
    const tui = transcript()
    tui.type('/')
    tui.type('row')
    assert.include(tui.screen, '1/30', 'every row of the loaded thread holds the query')
    const first = tui.find('row 1.')
    assert.strictEqual(tui.styleAt(first.x, first.y), Colors.key(darkTheme.badge), 'the current match stands out')
    const other = tui.find('row 2.')
    assert.strictEqual(tui.styleAt(other.x, other.y), Colors.key(darkTheme.warn), 'the other matches are marked too')
    tui.press('return')
    const second = tui.find('row 2.')
    assert.strictEqual(tui.styleAt(second.x, second.y), Colors.key(darkTheme.badge), 'Enter moves the current match')
  })

  it('matches a loaded payload while its card is folded, and shows the match it lands on', () => {
    const folded = transcript({ messages: [toolMessage(1, 'call-1', 'needle')] })
    assert.notInclude(folded.screen, 'the needle is in the output', 'a folded card draws no payload')
    folded.type('/')
    folded.type('needle')
    assert.include(folded.screen, '1/1', 'a loaded payload is a match whether or not the frame draws it')
    assert.deepStrictEqual(folded.model.timeline.expanded, ['call-1'], 'the card the reader lands on opens')
    assert.include(folded.screen, 'the needle is in the output', 'the reader reads the payload the match is in')
  })

  it('opens the folded card a picked payload match sits in, then Esc puts the folds and the place back', () => {
    const tui = transcript({
      messages: [
        toolMessage(1, 'call-1', 'needle one'),
        toolMessage(2, 'call-2', 'needle two'),
        message(3, 'agent', 'a needle in the open'),
        ...Array.from({ length: 30 }, (_, index) => message(index + 4, index % 2 === 0 ? 'human' : 'agent', `row ${index + 1}.`)),
      ],
    })
    tui.press('pageup')
    const place = tui.model.timeline.view
    assert.notInclude(tui.screen, 'the needle one is in the output', 'the folded cards sit above the window')
    tui.type('/')
    tui.type('needle')
    assert.include(tui.screen, '1/3', 'both loaded payloads and the open row match, in the order the rows are drawn')
    assert.include(tui.screen, 'the needle one is in the output', 'the match the reader landed on is drawn, not counted')
    assert.deepStrictEqual(tui.model.timeline.expanded, ['call-1'], 'only the card the reader is on opens')
    tui.press('return')
    assert.include(tui.screen, '2/3')
    assert.include(tui.screen, 'the needle two is in the output', 'the card that second match sits in is open too')
    assert.deepStrictEqual(tui.model.timeline.expanded, ['call-1', 'call-2'])
    tui.press('return')
    assert.include(tui.screen, '3/3', 'the row the frame already drew is the last match')
    assert.include(tui.screen, 'a needle in the open')
    tui.press('return')
    assert.include(tui.screen, '1/3', 'past the last match is the first one again')
    tui.press('escape')
    assert.strictEqual(tui.model.find.searching, false)
    assert.deepStrictEqual(tui.model.timeline.expanded, [], 'Esc folds the cards find opened')
    assert.deepStrictEqual(tui.model.timeline.view, place, 'and puts the reader back on the rows they left')
    assert.notInclude(tui.screen, 'the needle one is in the output')
  })

  it('keeps a match while the streamed step is posted as a message', () => {
    const streaming = transcript({
      live: { runId: 'r1', step: 1, text: 'streamed row here.', calls: [] },
    })
    streaming.type('/')
    streaming.type('streamed')
    assert.include(streaming.screen, '1/1')
    const posted: Message = {
      ...message(31, 'agent', 'streamed row here.'),
      parts: [
        { _tag: 'Text', text: 'streamed row here.' },
        { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r1', step: 1 } },
      ],
    }
    streaming.send({ _tag: 'Messages', thread: 't1', event: { _tag: 'Delta', message: posted, cursor: 31 } })
    assert.include(streaming.screen, '1/1', 'the same text is still one match after the rename')
  })

  it('never answers from another thread, and opening one closes the find', () => {
    const tui = transcript()
    tui.type('/')
    tui.type('row 12.')
    assert.include(tui.screen, '1/1')
    tui.send({ _tag: 'ThreadSelect', id: 't2' })
    assert.strictEqual(tui.model.find.searching, false, 'a new thread drops the query')
    assert.notInclude(tui.screen, '/ row 12.')
    tui.press('ctrl+p')
    tui.type('find')
    tui.press('return')
    tui.type('row 12.')
    assert.include(tui.screen, 'no match', 'the other thread holds no row of the first one')
  })

  it('Esc puts the reading place, the focus and the draft back', () => {
    const tui = transcript({ composer: { text: 'a thought I have not sent', caret: 26 } })
    tui.press('pageup', 'pageup')
    const before = tui.model.timeline.view
    assert.strictEqual(before.mode, 'anchored')
    tui.type('/')
    tui.type('row 4.')
    tui.press('return')
    tui.press('escape')
    assert.strictEqual(tui.model.find.searching, false)
    assert.strictEqual(tui.model.find.query.text, '')
    assert.deepStrictEqual(tui.model.timeline.view, before, 'the reader goes back to the rows they left')
    assert.strictEqual(tui.model.focus, 'timeline')
    assert.strictEqual(tui.model.composer.text, 'a thought I have not sent', 'the draft was never touched')
    assert.notInclude(tui.screen, '/ row 4.')
  })

  it('opens from the palette row too, which is the command an agent can run', () => {
    const tui = drive(base({ focus: 'composer' }))
    tui.press('ctrl+p')
    tui.type('find')
    tui.press('return')
    assert.strictEqual(tui.model.find.searching, true)
    assert.strictEqual(tui.model.focus, 'timeline', 'the query lands where the matches are drawn')
  })
})

/**
 * A match is a range of the row's own text, so the cells it marks are the cells of the thing the reader matched. Folding
 * is per code point, and `İ` (U+0130) is the one default-lowercase expansion in Unicode (`i` + a combining dot): every
 * other point folds to the same UTF-16 length, so only a row that holds one can put the folded offset out of step.
 */
describe('a row that lowercases to a different length', () => {
  const row: FindRow = { itemKey: 'm', sourceOffset: 0, text: 'İZ' }

  it('reports the source span of a match that sits after the expansion', () => {
    assert.deepStrictEqual(
      TranscriptFind.matches([row], 'z'),
      [{ itemKey: 'm', sourceOffset: 0, start: 1, length: 1 }],
      'the `z` is the second code unit of the row, not the third unit of its folded copy',
    )
  })

  it('marks the cells that span draws', () => {
    const [match] = TranscriptFind.matches([row], 'z')
    assert.isDefined(match)
    assert.deepStrictEqual(TranscriptFind.columns(row.text, match), { from: 1, width: 1 }, 'the `Z` glyph is one column in')
  })

  it('reports the expanded point itself as one source code unit', () => {
    assert.deepStrictEqual(
      TranscriptFind.matches([row], 'i\u0307'),
      [{ itemKey: 'm', sourceOffset: 0, start: 0, length: 1 }],
      'the two folded units of `İ` are one cell of the row: the row is never marked wider than itself',
    )
  })

  it('leaves a context-sensitive fold alone when the lengths agree', () => {
    const greek: FindRow = { itemKey: 'g', sourceOffset: 4, text: 'ΟΔΟΣ' }
    assert.deepStrictEqual(
      TranscriptFind.matches([greek], 'σ'),
      [],
      'the row folds as a whole string, so its last sigma is the final form and the medial query misses it',
    )
    assert.deepStrictEqual(
      TranscriptFind.matches([greek], 'ς'),
      [{ itemKey: 'g', sourceOffset: 4, start: 3, length: 1 }],
      'the final sigma the whole-string fold produced indexes the row it came from',
    )
  })
})
