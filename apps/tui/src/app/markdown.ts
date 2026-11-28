import { parseBlocks } from '@maocode/docklayout/markdown'
import type { Style } from '../render/style.ts'
import { Text } from '../render/text.ts'
import type { Theme } from './theme.ts'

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
