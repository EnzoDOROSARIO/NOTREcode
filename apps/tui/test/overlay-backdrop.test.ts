import { describe, expect, it } from '@effect/vitest'
import type { Message, MessagePart, Thread } from '@notrecode/threads/contracts'
import { type Model, TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import type { Rect, Screen } from '../src/render/screen.ts'

/**
 * An open overlay owns the screen: its own rectangle is painted in full, and the frame it sits on is dimmed, so a pane
 * border or a line of prose never reads as part of the overlay (the first thing a new user opens, at 100x30 and 120x40).
 * The rectangle is the one the overlay's own hit records, the same rect `view` fills.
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

let seq = 0
const message = (author: 'human' | 'agent', parts: ReadonlyArray<MessagePart>): Message => {
  seq += 1
  return { id: `m${seq}`, thread: 't1', seq, parts, author: author === 'human' ? human : agent, onBehalfOf: null, correlationId: 'c', at: 0 }
}

const conversation: ReadonlyArray<Message> = [
  message('human', [{ _tag: 'Text', text: 'The watcher test fails one run in ten. Find out why.' }]),
  message('agent', [
    { _tag: 'Text', text: 'The watcher races its first event with the `ready` line, and the wait is a sleep.' },
    { _tag: 'ToolCall', callId: 'c1', tool: 'fs.read', input: { path: 'packages/runtime/test/watcher.test.ts' } },
  ]),
]

const model = (width: number, height: number, change: Partial<Model> = {}): Model => ({
  ...TuiModel.initial({ width, height, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  threads: [thread('t1', 'Fix the flaky watcher test', 5), thread('t2', 'Port the inbox to the TUI', 4)],
  selected: 't1',
  messages: conversation,
  focus: 'composer',
  ...change,
})

const screen = (state: Model): Screen => view(state, darkTheme).screen

/** The rectangle the overlay fills, read from the hit it records (`overlayBox`), the same rect the scrim leaves alone. */
const area = (state: Model): Rect => {
  const hit = view(state, darkTheme).hits.find(entry => entry.target._tag === 'Overlay')
  if (hit === undefined) throw new Error('an open overlay records the rectangle it fills')
  return hit.rect
}

interface Point {
  readonly x: number
  readonly y: number
}

interface Through extends Point {
  /** The frame still paints this cell at full contrast, instead of stepping the glyph back behind the overlay. */
  readonly lit: boolean
}

const inside = (rect: Rect, { x, y }: Point): boolean => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height

/**
 * Every cell outside the overlay's rectangle that still shows the glyph the frame behind drew there — the pane borders
 * and prose that used to show through around an overlay. The status line is skipped: it is the overlay's own key hints.
 */
const through = (state: Model): ReadonlyArray<Through> => {
  const open = screen(state)
  const behind = screen({ ...state, overlay: { _tag: 'None' } })
  const rect = area(state)
  return open.chars.flatMap((char, index) => {
    const point = { x: index % open.width, y: Math.floor(index / open.width) }
    const shows = behind.chars[index] !== ' ' && char === behind.chars[index] && point.y < open.height - 1 && !inside(rect, point)
    return shows ? [{ ...point, lit: open.styles[index]?.dim !== true }] : []
  })
}

const painted = (state: Model): ReadonlyArray<string> =>
  through(state)
    .filter(cell => cell.lit)
    .map(({ x, y }) => `${x},${y}`)

/** The cells of the overlay's own rectangle the scrim dimmed, which no overlay shows. */
const dimmedInRect = (state: Model): ReadonlyArray<string> => {
  const open = screen(state)
  const rect = area(state)
  const points = Array.from({ length: rect.height }, (_, row) => rect.y + row).flatMap(y =>
    Array.from({ length: rect.width }, (_, column) => ({ x: rect.x + column, y })),
  )
  return points
    .filter(point => point.y < open.height - 1 && point.x < open.width && open.styles[point.y * open.width + point.x]?.dim === true)
    .map(({ x, y }) => `${x},${y}`)
}

describe('an open overlay', () => {
  for (const size of [
    { width: 100, height: 30 },
    { width: 120, height: 40 },
  ]) {
    it(`dims the frame behind the keys at ${size.width}x${size.height}, and paints its own rectangle whole`, () => {
      const help = model(size.width, size.height, { overlay: { _tag: 'Help', page: 'current', scroll: 0 } })
      expect(through(help).length).toBeGreaterThan(0)
      expect(painted(help)).toEqual([])
      expect(dimmedInRect(help)).toEqual([])
    })
  }

  it('dims the frame behind the palette too, and leaves the closed frame whole', () => {
    const palette = model(100, 30, { overlay: { _tag: 'Palette', query: { text: '', caret: 0 }, index: 0 } })
    expect(through(palette).length).toBeGreaterThan(0)
    expect(painted(palette)).toEqual([])
    expect(dimmedInRect(palette)).toEqual([])

    // Closing it leaves a frame with nothing dimmed, so the panes read at full contrast again.
    expect(screen(model(100, 30)).styles.filter(style => style.dim === true)).toEqual([])
  })
})
