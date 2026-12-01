import { Text } from '../render/text.ts'
import type { Field } from './model.ts'

/**
 * Paste blocks, adapted from opencode's prompt paste summary (`[Pasted ~N lines]`, expanded on submit): the composer
 * keeps the full text beside the marker and expands it in place instead of waiting for submit.
 */

/** A long bracketed paste kept as one line in the composer: `[pasted 42 lines]`, expanded in place on demand. */
export interface PasteBlock {
  readonly marker: string
  readonly text: string
  readonly expanded: boolean
}

interface ComposerBlock {
  readonly index: number
  /** The block's header row in the composer, and the last row it occupies. */
  readonly row: number
  readonly endRow: number
  readonly column: number
  readonly width: number
}

interface ComposerView {
  readonly rows: ReadonlyArray<string>
  readonly caret: { readonly row: number; readonly column: number }
  readonly blocks: ReadonlyArray<ComposerBlock>
  /** The draft caret at each cell in a drawn row, including its trailing boundary. */
  readonly offsets: (row: number) => ReadonlyArray<number>
  /** The row and column of a draft offset, after wrapping. */
  readonly position: (offset: number) => { readonly row: number; readonly column: number }
}

/** A marker as it sits in the composer text, so a chip can be found again without the block list. */
const markerPattern = /\[pasted \d+ lines\]/gu

interface Span {
  readonly from: number
  readonly to: number
}

/**
 * The chip a caret sits against: a paste block is one token in the draft, so a backspace or a delete that touches its
 * marker removes the marker whole — half a marker would leave its text behind, since a block survives only by its
 * marker. `back` is the chip a backspace reaches (the caret at its end, or inside it); `forward` the one a delete
 * reaches (the caret at its start, or inside it).
 */
const chipAt = (text: string, caret: number, direction: 'back' | 'forward'): Span | undefined => {
  for (const match of text.matchAll(markerPattern)) {
    const from = match.index
    const to = from + match[0].length
    const touched = direction === 'back' ? from < caret && caret <= to : from <= caret && caret < to
    if (touched) return { from, to }
  }
  return undefined
}

/** A paste longer than this many lines (or characters) collapses; shorter ones stay in the composer as typed. */
const collapses = (text: string): boolean => text.split('\n').length >= 4 || text.length > 400

const markerFor = (text: string): string => `[pasted ${text.split('\n').length} lines]`

interface Occurrence {
  readonly start: number
  readonly end: number
  readonly block: PasteBlock
  readonly index: number
}

const occurrencesOf = (text: string, pastes: ReadonlyArray<PasteBlock>): ReadonlyArray<Occurrence> => {
  const found: Array<Occurrence> = []
  let cursor = 0
  pastes.forEach((block, index) => {
    const start = text.indexOf(block.marker, cursor)
    if (start === -1) return
    found.push({ start, end: start + block.marker.length, block, index })
    cursor = start + block.marker.length
  })
  return found
}

/** Replaces every surviving paste marker with its full text: what a submit sends, always. */
const expandPastes = (text: string, pastes: ReadonlyArray<PasteBlock>): string => {
  let out = text
  let cursor = 0
  for (const occurrence of occurrencesOf(text, pastes)) {
    const at = out.indexOf(occurrence.block.marker, cursor)
    if (at === -1) continue
    out = out.slice(0, at) + occurrence.block.text + out.slice(at + occurrence.block.marker.length)
    cursor = at + occurrence.block.text.length
  }
  return out
}

/** Keeps the blocks whose marker is still in the text, in order; editing one marker out drops its block. */
const keepPastes = (text: string, pastes: ReadonlyArray<PasteBlock>): ReadonlyArray<PasteBlock> =>
  occurrencesOf(text, pastes).map(occurrence => occurrence.block)

interface WrappedRow {
  readonly text: string
  readonly start: number
}

/** A wrap only drops whitespace. Locate each row in its own logical line, without matching text on a later line. */
const wrappedRows = (display: string, width: number): ReadonlyArray<WrappedRow> => {
  let start = 0
  return display.split('\n').flatMap(line => {
    let next = 0
    const rows = Text.wrap(line, width).map(text => {
      const at = line.indexOf(text, next)
      next = at + text.length
      return { text, start: start + at }
    })
    start += line.length + 1
    return rows
  })
}

/** The collapsed header (`▸ [pasted 42 lines]`) or expanded header plus the full text, and where each row sits. */
const composerView = (field: Field, pastes: ReadonlyArray<PasteBlock>, width: number): ComposerView => {
  const occurrences = occurrencesOf(field.text, pastes)
  const parts: Array<string> = []
  const spans: Array<{
    readonly fieldFrom: number
    readonly fieldTo: number
    readonly displayFrom: number
    readonly displayTo: number
    readonly caretTo: number
    readonly chip: boolean
  }> = []
  const blockSpans: Array<{ readonly index: number; readonly displayFrom: number; readonly displayTo: number; readonly width: number }> = []
  let fieldCursor = 0
  let displayCursor = 0
  for (const occurrence of occurrences) {
    const before = field.text.slice(fieldCursor, occurrence.start)
    if (before !== '') {
      parts.push(before)
      spans.push({
        fieldFrom: fieldCursor,
        fieldTo: occurrence.start,
        displayFrom: displayCursor,
        displayTo: displayCursor + before.length,
        caretTo: displayCursor + before.length,
        chip: false,
      })
      displayCursor += before.length
    }
    const header = `${occurrence.block.expanded ? '▾' : '▸'} ${occurrence.block.marker}`
    const body = occurrence.block.expanded ? `\n${occurrence.block.text}` : ''
    const token = header + body
    parts.push(token)
    spans.push({
      fieldFrom: occurrence.start,
      fieldTo: occurrence.end,
      displayFrom: displayCursor,
      displayTo: displayCursor + token.length,
      // An expanded block keeps the caret on its header: the body can be taller than the composer, and the header is
      // where the user clicks to collapse it again.
      caretTo: displayCursor + header.length,
      chip: true,
    })
    blockSpans.push({ index: occurrence.index, displayFrom: displayCursor, displayTo: displayCursor + token.length, width: Text.width(header) })
    displayCursor += token.length
    fieldCursor = occurrence.end
  }
  const tail = field.text.slice(fieldCursor)
  if (tail !== '') {
    parts.push(tail)
    spans.push({
      fieldFrom: fieldCursor,
      fieldTo: field.text.length,
      displayFrom: displayCursor,
      displayTo: displayCursor + tail.length,
      caretTo: displayCursor + tail.length,
      chip: false,
    })
  }
  const display = parts.join('')
  const at = (offset: number): number => {
    let previous = 0
    for (const span of spans) {
      if (offset < span.fieldFrom) return span.displayFrom
      if (offset <= span.fieldTo) {
        if (offset === span.fieldTo) return span.caretTo
        return span.displayFrom + offset - span.fieldFrom
      }
      previous = span.displayTo
    }
    return Math.max(previous, Math.min(offset, display.length))
  }
  const tabs = Array.from(display.matchAll(/\t/gu), match => match.index)
  const widened = (offset: number): number => offset + tabs.filter(tab => tab < offset).length
  const layout = wrappedRows(display.replace(/\t/gu, '  '), width)
  const laidOutAt = (offset: number) => {
    const index = widened(offset)
    const row = Math.max(
      0,
      layout.findLastIndex(line => line.start <= index),
    )
    const line = layout[row]
    return { row, column: line === undefined ? 0 : Text.width(line.text.slice(0, index - line.start)) }
  }
  const fieldAt = (index: number): number => {
    const offset = index - tabs.filter((tab, added) => tab + added < index).length
    const span = spans.find(entry => offset <= entry.displayTo)
    if (span === undefined) return field.text.length
    if (!span.chip) return span.fieldFrom + offset - span.displayFrom
    return offset * 2 < span.displayFrom + span.caretTo ? span.fieldFrom : span.fieldTo
  }
  const offsets = (row: number): ReadonlyArray<number> => {
    const line = layout[row]
    if (line === undefined) return [field.text.length]
    const cells: Array<number> = []
    let index = line.start
    for (const grapheme of Text.graphemes(line.text)) {
      const offset = fieldAt(index)
      const width = Text.width(grapheme)
      for (let column = 0; column < width; column++) cells.push(offset)
      index += grapheme.length
    }
    return [...cells, fieldAt(index)]
  }
  const position = (offset: number) => laidOutAt(at(offset))
  const blocks = blockSpans.map(span => ({
    index: span.index,
    ...laidOutAt(span.displayFrom),
    endRow: laidOutAt(Math.max(span.displayFrom, span.displayTo - 1)).row,
    width: span.width,
  }))
  return { rows: layout.map(line => line.text), caret: position(field.caret), blocks, offsets, position }
}

/** The paste-block helpers the composer, the layout and the update share. */
export class Pastes {
  static readonly collapses = collapses
  static readonly markerFor = markerFor
  static readonly chipAt = chipAt
  static readonly expand = expandPastes
  static readonly keep = keepPastes
  static readonly view = composerView
}
