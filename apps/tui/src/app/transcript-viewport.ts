/** One drawn row: its item and where it starts in that item's source text (a logical offset, never a cell column). */
export interface ViewportRow {
  readonly itemKey: string
  readonly sourceOffset: number
}

/** One item as the rows it wraps to at one width, top first, with the item keys it may be drawn or posted under. */
export interface ViewportBlock {
  readonly itemKey: string
  /** Keys this block answers to: a live→posted rename (`live:0` → message id) and an `agent.step` `(runId, step)` stamp. */
  readonly aliases: ReadonlyArray<string>
  readonly sourceOffset: number
  /** Rows top first: their source offsets increase down the block. */
  readonly rows: ReadonlyArray<ViewportRow>
  /** The item a click may select; a spacer row is not selectable. */
  readonly selectable: boolean
}

/** `tail` follows the newest row; `anchored` holds one source row in place while rows arrive and while the width changes. */
export type ViewportMode = 'tail' | 'anchored'

export interface ViewportState {
  readonly mode: ViewportMode
  /** While anchored: the first and the last drawn row, as source anchors. Null at the tail. */
  readonly top: ViewportRow | null
  readonly bottom: ViewportRow | null
  readonly selected: string | null
}

/** A row as drawn: the block's aliases and selectability carried per row. */
export interface DrawnRow extends ViewportRow {
  readonly aliases: ReadonlyArray<string>
  readonly selectable: boolean
}

interface Geometry {
  readonly rows: ReadonlyArray<DrawnRow>
  readonly room: number
  readonly start: number
}

const tailState = (selected: string | null): ViewportState => ({ mode: 'tail', top: null, bottom: null, selected })

/** Every block expanded to its rows, top first. */
const flatten = (blocks: ReadonlyArray<ViewportBlock>): ReadonlyArray<DrawnRow> =>
  blocks.flatMap(block => block.rows.map(row => ({ ...row, aliases: block.aliases, selectable: block.selectable })))

const sameItem = (row: DrawnRow, anchor: ViewportRow): boolean => row.itemKey === anchor.itemKey || row.aliases.includes(anchor.itemKey)

/**
 * Where an anchor lands in a new row list: the row at its own source offset in its own item or alias, else the nearest
 * row below it there, else the nearest above, else the nearest row below in the whole transcript.
 */
const locate = (rows: ReadonlyArray<DrawnRow>, anchor: ViewportRow): number => {
  const own = rows.flatMap((row, index) => (sameItem(row, anchor) ? [{ row, index }] : []))
  const exact = own.find(entry => entry.row.sourceOffset === anchor.sourceOffset)
  if (exact !== undefined) return exact.index
  const below = own.find(entry => entry.row.sourceOffset > anchor.sourceOffset)
  if (below !== undefined) return below.index
  const above = own.findLast(entry => entry.row.sourceOffset < anchor.sourceOffset)
  if (above !== undefined) return above.index
  const nearest = rows.findIndex(entry => entry.sourceOffset >= anchor.sourceOffset)
  return nearest !== -1 ? nearest : rows.length - 1
}

/** The drawn window: its rows and where it starts, clamped so a tall window shrinks to the content and never blanks. */
const geometry = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): Geometry => {
  const rows = flatten(blocks)
  if (height <= 0 || rows.length === 0) return { rows, room: 0, start: 0 }
  const room = Math.min(height, rows.length)
  if (state.mode === 'tail' || state.top === null) return { rows, room, start: rows.length - room }
  return { rows, room, start: Math.min(locate(rows, state.top), rows.length - room) }
}

/**
 * The transcript viewport: pure geometry over the rows the timeline would draw, so the reader's place survives content
 * arriving below, folds opening and closing above, and a resize that rewraps every row.
 */
export class TranscriptViewport {
  /** A viewport over `blocks` starting at the tail. */
  static readonly make = (selected: string | null = null): ViewportState => tailState(selected)

  static readonly mode = (state: ViewportState): ViewportMode => state.mode

  static readonly atLatest = (state: ViewportState): boolean => state.mode === 'tail'

  static readonly selected = (state: ViewportState): string | null => state.selected

  static readonly total = (blocks: ReadonlyArray<ViewportBlock>): number => blocks.reduce((sum, block) => sum + block.rows.length, 0)

  /** The rows drawn in a `height`-row window, top first. */
  static readonly visible = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): ReadonlyArray<DrawnRow> => {
    const window = geometry(state, height, blocks)
    return window.rows.slice(window.start, window.start + window.room)
  }

  /** How many rows sit above the window: 0 once the reader reaches the first loaded row. */
  static readonly above = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): number => geometry(state, height, blocks).start

  /** How many rows sit below the window. */
  static readonly below = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): number => {
    const window = geometry(state, height, blocks)
    return Math.max(0, window.rows.length - window.start - window.room)
  }

  /** Scrolls `delta` rows from the drawn window; clamped to the content, and reaching the end returns to the tail. */
  static readonly scroll = (state: ViewportState, height: number, delta: number, blocks: ReadonlyArray<ViewportBlock>): ViewportState => {
    if (delta === 0) return state
    const window = geometry(state, height, blocks)
    if (window.room === 0) return tailState(state.selected)
    const next = Math.max(0, Math.min(window.rows.length - window.room, window.start + delta))
    if (next >= window.rows.length - window.room) return tailState(state.selected)
    return { mode: 'anchored', top: window.rows[next] ?? null, bottom: window.rows[next + window.room - 1] ?? null, selected: state.selected }
  }

  /** Jump to latest: the true tail, never a remembered row. */
  static readonly latest = (state: ViewportState): ViewportState => tailState(state.selected)

  /**
   * Scrolls the least that brings `itemKey` on screen: an item already drawn leaves the window where the reader put it,
   * and one below the window becomes its top row, as following a selection does.
   */
  static readonly show = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>, itemKey: string): ViewportState => {
    const same = (row: DrawnRow) => row.itemKey === itemKey || row.aliases.includes(itemKey)
    const target = geometry(state, height, blocks).rows.find(row => same(row))
    return target === undefined ? state : TranscriptViewport.at(state, height, blocks, target)
  }

  /**
   * Anchors the window so `row` is its top row; a row already drawn leaves the window where the reader put it, and a row
   * inside the last window-full stays at the tail, as jumping to the newest rows does.
   */
  static readonly at = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>, row: ViewportRow): ViewportState => {
    const window = geometry(state, height, blocks)
    if (window.room === 0) return tailState(state.selected)
    if (!window.rows.some(entry => sameItem(entry, row))) return state
    const target = locate(window.rows, row)
    if (target >= window.start && target < window.start + window.room) return state
    const end = window.rows.length - window.room
    if (target >= end) return tailState(state.selected)
    return { mode: 'anchored', top: window.rows[target] ?? null, bottom: window.rows[target + window.room - 1] ?? null, selected: state.selected }
  }

  /**
   * The same reading after the width or the content changed. The first drawn row stays first, else the last drawn row,
   * else the nearest surviving neighbour of a deleted item.
   */
  static readonly rewrap = (state: ViewportState, blocks: ReadonlyArray<ViewportBlock>): ViewportState => {
    const rows = flatten(blocks)
    const kept = state.selected ?? ''
    const selected = rows.some(row => row.selectable && (row.itemKey === kept || row.aliases.includes(kept))) ? state.selected : null
    if (state.mode === 'tail' || rows.length === 0) return tailState(selected)
    const top = state.top ?? state.bottom
    if (top === null) return tailState(selected)
    const start = locate(rows, top)
    return {
      mode: 'anchored',
      top: rows[start] ?? null,
      bottom: state.bottom === null ? null : (rows[locate(rows, state.bottom)] ?? null),
      selected,
    }
  }

  static readonly select = (state: ViewportState, itemKey: string | null): ViewportState => ({ ...state, selected: itemKey })
}
