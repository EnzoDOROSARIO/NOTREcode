/**
 * The block shapes a timeline draws: enough Markdown for model answers, split once for every shell. The terminal renders
 * rows (`markdownLines` in apps/tui) from these blocks; the web renders its own richer parse (tables, item blocks) with
 * the same nesting rules, so a nested list draws its hierarchy on both surfaces.
 */

/** One list item: its text, then the lists indented under it, each counting from its own first number. */
interface ListItem {
  readonly text: string
  readonly nested: ReadonlyArray<List>
}

/** `start` is the first item's number when an ordered list does not start at 1. */
export interface List {
  readonly _tag: 'List'
  readonly ordered: boolean
  readonly start?: number
  readonly items: ReadonlyArray<ListItem>
}

export type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | List
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string }
  | { readonly _tag: 'Quote'; readonly text: string }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/u
const listMarker = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/u
const heading = /^(#{1,6})\s+(.*)$/u
const quote = /^>\s?(.*)$/u

/** Columns a line starts with, a tab counting up to the next four-column stop. */
const indentOf = (line: string): number => {
  let width = 0
  for (const character of line) {
    if (character === ' ') width += 1
    else if (character === '\t') width += 4 - (width % 4)
    else break
  }
  return width
}

interface Marked {
  readonly indent: number
  readonly ordered: boolean
  readonly number: number
  readonly text: string
}

/** A list line's marker: how far it sits in, whether it counts, and its text after the marker. */
const markedOf = (line: string): Marked | undefined => {
  const match = listMarker.exec(line)
  if (match === null) return undefined
  const marker = match[2] ?? '-'
  const ordered = /\d/u.test(marker)
  return { indent: indentOf(match[1] ?? ''), ordered, number: ordered ? Number.parseInt(marker, 10) : 1, text: match[3] ?? '' }
}

interface ListRun {
  readonly list: List
  readonly next: number
}

/**
 * One list from `lines[index]`, a marked line, to the first line that is not its own: a marker indented deeper opens a
 * list under the current item, a line indented deeper without a marker continues the item's text, and a blank line
 * keeps the list going when the next line is one of its items or indented under them (a loose list).
 */
const listFrom = (lines: ReadonlyArray<string>, index: number): ListRun => {
  const first = markedOf(lines[index] ?? '')
  const base = first?.indent ?? 0
  const ordered = first?.ordered ?? false
  const items: Array<{ text: string; nested: Array<List> }> = []
  let at = index
  while (at < lines.length) {
    const line = lines[at] ?? ''
    if (line.trim() === '') {
      let ahead = at + 1
      while (ahead < lines.length && (lines[ahead] ?? '').trim() === '') ahead += 1
      const after = lines[ahead] ?? ''
      const marked = markedOf(after)
      const continues =
        marked === undefined
          ? indentOf(after) > base && after.trim() !== ''
          : marked.indent > base || (marked.indent === base && marked.ordered === ordered)
      if (ahead >= lines.length || !continues) break
      at = ahead
      continue
    }
    const marked = markedOf(line)
    const current = items.at(-1)
    if (marked !== undefined) {
      if (marked.indent < base) break
      if (marked.indent > base && current !== undefined) {
        const child = listFrom(lines, at)
        current.nested.push(child.list)
        at = child.next
        continue
      }
      if (marked.ordered !== ordered) break
      items.push({ text: marked.text, nested: [] })
      at += 1
      continue
    }
    if (current === undefined || indentOf(line) <= base || fence.test(line)) break
    current.text = `${current.text}\n${line.trim()}`
    at += 1
  }
  const start = first?.number ?? 1
  return { list: ordered && start !== 1 ? { _tag: 'List', ordered, start, items } : { _tag: 'List', ordered, items }, next: at }
}

/**
 * Splits Markdown into blocks. An unclosed fence (a code block still streaming) runs to the end, so a partial answer
 * draws as code instead of jumping between shapes as it arrives.
 */
export const parseBlocks = (source: string): ReadonlyArray<Block> => {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: Array<Block> = []
  let paragraph: Array<string> = []
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ _tag: 'Paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const opened = fence.exec(line)
    if (opened !== null) {
      flush()
      const marker = opened[1] ?? '```'
      const body: Array<string> = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith(marker)) {
        body.push(lines[index] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'Code', language: opened[2] ?? '', text: body.join('\n') })
      index += 1
      continue
    }
    const title = heading.exec(line)
    if (title !== null) {
      flush()
      blocks.push({ _tag: 'Heading', level: (title[1] ?? '#').length, text: title[2] ?? '' })
      index += 1
      continue
    }
    if (listMarker.test(line)) {
      flush()
      const { list, next } = listFrom(lines, index)
      blocks.push(list)
      index = next
      continue
    }
    if (quote.test(line)) {
      flush()
      const quoted: Array<string> = []
      while (index < lines.length && quote.test(lines[index] ?? '')) {
        quoted.push(quote.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'Quote', text: quoted.join('\n') })
      continue
    }
    if (line.trim() === '') flush()
    else paragraph.push(line)
    index += 1
  }
  flush()
  return blocks
}
