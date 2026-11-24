// parseBlocks is ported from apps/web/src/web/markdown.ts (this repository, MIT), so both UIs split answers the same way.
import type { Style } from '../render/style.ts'
import { Text } from '../render/text.ts'
import type { Theme } from './theme.ts'

type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | { readonly _tag: 'List'; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string }
  | { readonly _tag: 'Quote'; readonly text: string }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/u
const bullet = /^\s*[-*+]\s+(.*)$/u
const numbered = /^\s*\d+[.)]\s+(.*)$/u
const heading = /^(#{1,6})\s+(.*)$/u
const quote = /^>\s?(.*)$/u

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
    const listPattern = bullet.test(line) ? bullet : numbered.test(line) ? numbered : undefined
    if (listPattern !== undefined) {
      flush()
      const items: Array<string> = []
      while (index < lines.length && listPattern.test(lines[index] ?? '')) {
        items.push(listPattern.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'List', ordered: listPattern === numbered, items })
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

/** A run of text in one style. */
export interface Span {
  readonly text: string
  readonly style: Style
}

/** One terminal row of a rendered block: spans laid out left to right, starting `indent` columns in. */
export interface Line {
  readonly spans: ReadonlyArray<Span>
  /** A full-width background for the row (code blocks, cards). */
  readonly fill?: Style
}

/** `code` spans and `**strong**` as styled spans; everything else stays text. Markers never break across lines. */
const inline = (text: string, base: Style, theme: Theme): ReadonlyArray<Span> =>
  text
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/u)
    .filter(part => part !== '')
    .map(part => {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return { text: part.slice(1, -1), style: theme.inlineCode }
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return { text: part.slice(2, -2), style: { ...base, bold: true } }
      return { text: part, style: base }
    })

/** Wraps `text` to `width`, then styles each wrapped row's inline markup. */
const wrapped = (text: string, width: number, prefix: string, rest: string, base: Style, theme: Theme): ReadonlyArray<Line> =>
  Text.wrap(text, Math.max(1, width - prefix.length)).map((row, index) => ({
    spans: [{ text: index === 0 ? prefix : rest, style: theme.muted }, ...inline(row, base, theme)],
  }))

/**
 * Markdown as terminal rows at `width` columns: headings bold, lists with markers, quotes with a bar, code blocks on a
 * shaded background with their language, never wrapped (a long code line is cut so columns stay aligned).
 */
export const markdownLines = (source: string, width: number, theme: Theme): ReadonlyArray<Line> => {
  const lines: Array<Line> = []
  parseBlocks(source).forEach((block, index) => {
    if (index > 0) lines.push({ spans: [] })
    switch (block._tag) {
      case 'Paragraph':
        lines.push(...wrapped(block.text, width, '', '', theme.text, theme))
        return
      case 'Heading':
        lines.push(...wrapped(block.text, width, '', '', theme.heading, theme))
        return
      case 'List':
        block.items.forEach((item, position) => {
          const marker = block.ordered ? `${position + 1}. ` : '• '
          lines.push(...wrapped(item, width, marker, ' '.repeat(marker.length), theme.text, theme))
        })
        return
      case 'Quote':
        lines.push(...wrapped(block.text, width, '▎ ', '▎ ', theme.muted, theme))
        return
      case 'Code': {
        const label = block.language === '' ? 'code' : block.language
        lines.push({ spans: [{ text: ` ${label}`, style: theme.codeLabel }], fill: theme.codeBlock })
        for (const row of block.text.split('\n'))
          lines.push({ spans: [{ text: ` ${row.replace(/\t/gu, '  ')}`, style: theme.codeBlock }], fill: theme.codeBlock })
        return
      }
    }
  })
  return lines
}
