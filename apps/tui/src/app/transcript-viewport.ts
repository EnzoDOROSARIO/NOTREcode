/** One drawn row: its item and where it starts in that item's source text (a logical offset, never a cell column). */
export interface ViewportRow {
  readonly itemKey: string
  readonly sourceOffset: number
}

/** A row as drawn: the block's aliases and selectability carried per row, so windowing copies nothing. */
export interface DrawnRow extends ViewportRow {
  readonly aliases: ReadonlyArray<string>
  readonly selectable: boolean
}

/** One item as the rows it wraps to at one width, top first, with the item keys it may be drawn or posted under. */
export interface ViewportBlock {
  readonly itemKey: string
  /** Keys this block answers to: a live→posted rename (`live:0` → message id) and an `agent.step` `(runId, step)` stamp. */
  readonly aliases: ReadonlyArray<string>
  readonly sourceOffset: number
  /** Rows top first: their source offsets increase down the block. */
  readonly rows: ReadonlyArray<DrawnRow>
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

/** The rows a frame draws, and where they start in the whole transcript. */
export interface ViewportWindow {
  readonly rows: ReadonlyArray<DrawnRow>
  readonly start: number
  readonly total: number
}

interface Geometry {
  /** Every row the blocks hold. */
  readonly total: number
  readonly room: number
  readonly start: number
}

const tailState = (selected: string | null): ViewportState => ({ mode: 'tail', top: null, bottom: null, selected })

/** Every row the blocks hold: one addition per block, never a copy of a row. */
const totalOf = (blocks: ReadonlyArray<ViewportBlock>): number => blocks.reduce((sum, block) => sum + block.rows.length, 0)

/** The row at one position in the flattened list. */
const rowsAt = (blocks: ReadonlyArray<ViewportBlock>, index: number): DrawnRow | undefined => {
  let offset = 0
  for (const block of blocks) {
    if (index < offset + block.rows.length) return block.rows[index - offset]
    offset += block.rows.length
  }
  return undefined
}

/** The rows from `start` for `room` rows: the blocks' own rows, sliced, never rebuilt. */
const windowRows = (blocks: ReadonlyArray<ViewportBlock>, start: number, room: number): ReadonlyArray<DrawnRow> => {
  const rows: Array<DrawnRow> = []
  let offset = 0
  for (const block of blocks) {
    if (rows.length >= room) break
    const end = offset + block.rows.length
    if (end > start) rows.push(...block.rows.slice(Math.max(0, start - offset), Math.min(block.rows.length, start + room - offset)))
    offset = end
  }
  return rows
}

const sameItem = (block: ViewportBlock, anchor: ViewportRow): boolean => block.itemKey === anchor.itemKey || block.aliases.includes(anchor.itemKey)

/**
 * Where an anchor lands in a new row list: the row at its own source offset in its own item or alias, else the nearest
 * row below it there, else the nearest above, else the nearest row below in the whole transcript.
 */
const locate = (blocks: ReadonlyArray<ViewportBlock>, anchor: ViewportRow): number => {
  let offset = 0
  let exact = -1
  let below = -1
  let above = -1
  for (const block of blocks) {
    if (sameItem(block, anchor))
      for (const [row, entry] of block.rows.entries()) {
        if (entry.sourceOffset === anchor.sourceOffset) exact = exact === -1 ? offset + row : exact
        else if (entry.sourceOffset > anchor.sourceOffset) below = below === -1 ? offset + row : below
        else above = offset + row
      }
    offset += block.rows.length
  }
  if (exact !== -1) return exact
  if (below !== -1) return below
  if (above !== -1) return above
  offset = 0
  for (const block of blocks) {
    for (const [row, entry] of block.rows.entries()) if (entry.sourceOffset >= anchor.sourceOffset) return offset + row
    offset += block.rows.length
  }
  return offset - 1
}

/** The drawn window: its bounds, clamped so a tall window shrinks to the content and never blanks. */
const geometry = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): Geometry => {
  const total = totalOf(blocks)
  if (height <= 0 || total === 0) return { total, room: 0, start: 0 }
  const room = Math.min(height, total)
  if (state.mode === 'tail' || state.top === null) return { total, room, start: total - room }
  return { total, room, start: Math.min(locate(blocks, state.top), total - room) }
}

/** The position of the first row an item key stands for, or -1. */
const indexOf = (blocks: ReadonlyArray<ViewportBlock>, itemKey: string): number => {
  let offset = 0
  for (const block of blocks) {
    for (const [row, entry] of block.rows.entries()) if (entry.itemKey === itemKey || entry.aliases.includes(itemKey)) return offset + row
    offset += block.rows.length
  }
  return -1
}

/** Whether `itemKey` still names a selectable row. */
const selectableItem = (blocks: ReadonlyArray<ViewportBlock>, itemKey: string): boolean =>
  blocks.some(block => block.rows.some(row => row.selectable && (row.itemKey === itemKey || row.aliases.includes(itemKey))))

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

  static readonly total = totalOf

  /** The rows drawn in a `height`-row window, top first. */
  static readonly visible = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): ReadonlyArray<DrawnRow> => {
    const window = geometry(state, height, blocks)
    return windowRows(blocks, window.start, window.room)
  }

  /** The window the frame draws, and where it starts in the whole transcript: what a view slices without counting rows. */
  static readonly window = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): ViewportWindow => {
    const window = geometry(state, height, blocks)
    return { rows: windowRows(blocks, window.start, window.room), start: window.start, total: window.total }
  }

  /** How many rows sit above the window: 0 once the reader reaches the first loaded row. */
  static readonly above = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): number => geometry(state, height, blocks).start

  /** How many rows sit below the window. */
  static readonly below = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>): number => {
    const window = geometry(state, height, blocks)
    return Math.max(0, window.total - window.start - window.room)
  }

  /** Scrolls `delta` rows from the drawn window; clamped to the content, and reaching the end returns to the tail. */
  static readonly scroll = (state: ViewportState, height: number, delta: number, blocks: ReadonlyArray<ViewportBlock>): ViewportState => {
    if (delta === 0) return state
    const window = geometry(state, height, blocks)
    if (window.room === 0) return tailState(state.selected)
    const next = Math.max(0, Math.min(window.total - window.room, window.start + delta))
    if (next >= window.total - window.room) return tailState(state.selected)
    return { mode: 'anchored', top: rowsAt(blocks, next) ?? null, bottom: rowsAt(blocks, next + window.room - 1) ?? null, selected: state.selected }
  }

  /** Jump to latest: the true tail, never a remembered row. */
  static readonly latest = (state: ViewportState): ViewportState => tailState(state.selected)

  /**
   * Scrolls the least that brings `itemKey` on screen: an item already drawn leaves the window where the reader put it,
   * and one below the window becomes its top row, as following a selection does.
   */
  static readonly show = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>, itemKey: string): ViewportState => {
    const target = indexOf(blocks, itemKey)
    const row = target === -1 ? undefined : rowsAt(blocks, target)
    return row === undefined ? state : TranscriptViewport.at(state, height, blocks, row)
  }

  /**
   * Anchors the window so `row` is its top row; a row already drawn leaves the window where the reader put it, and a row
   * inside the last window-full stays at the tail, as jumping to the newest rows does.
   */
  static readonly at = (state: ViewportState, height: number, blocks: ReadonlyArray<ViewportBlock>, row: ViewportRow): ViewportState => {
    const window = geometry(state, height, blocks)
    if (window.room === 0) return tailState(state.selected)
    if (!blocks.some(block => sameItem(block, row))) return state
    const target = locate(blocks, row)
    if (target >= window.start && target < window.start + window.room) return state
    const end = window.total - window.room
    if (target >= end) return tailState(state.selected)
    return { mode: 'anchored', top: rowsAt(blocks, target) ?? null, bottom: rowsAt(blocks, target + window.room - 1) ?? null, selected: state.selected }
  }

  /**
   * The same reading after the width or the content changed. The first drawn row stays first, else the last drawn row,
   * else the nearest surviving neighbour of a deleted item.
   */
  static readonly rewrap = (state: ViewportState, blocks: ReadonlyArray<ViewportBlock>): ViewportState => {
    const kept = state.selected ?? ''
    const selected = state.selected !== null && selectableItem(blocks, kept) ? state.selected : null
    if (state.mode === 'tail' || totalOf(blocks) === 0) return tailState(selected)
    const top = state.top ?? state.bottom
    if (top === null) return tailState(selected)
    return {
      mode: 'anchored',
      top: rowsAt(blocks, locate(blocks, top)) ?? null,
      bottom: state.bottom === null ? null : (rowsAt(blocks, locate(blocks, state.bottom)) ?? null),
      selected,
    }
  }

  static readonly select = (state: ViewportState, itemKey: string | null): ViewportState => ({ ...state, selected: itemKey })
}
