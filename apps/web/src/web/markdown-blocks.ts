import { css } from './design/css.ts'

/**
 * The Markdown the timeline draws, as data and classes: the block parser, the link rule and the styles
 * `views/markdown-view.ts` draws. No framework here.
 */

type Align = 'left' | 'center' | 'right'

/** The block shapes the timeline draws: enough Markdown for model answers, drawn as elements (never `innerHTML`). */
export type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | { readonly _tag: 'List'; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string; readonly open?: true }
  | { readonly _tag: 'Quote'; readonly text: string }
  | {
      readonly _tag: 'Table'
      readonly header: ReadonlyArray<string>
      readonly align: ReadonlyArray<Align>
      readonly rows: ReadonlyArray<ReadonlyArray<string>>
    }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/
const bullet = /^\s*[-*+]\s+(.*)$/
const numbered = /^\s*\d+[.)]\s+(.*)$/
const heading = /^(#{1,6})\s+(.*)$/
const quote = /^>\s?(.*)$/
const delimiterCell = /^:?-+:?$/
const httpUrl = /^https?:\/\//i
const scheme = /^[a-z][a-z0-9+.-]*:/i

/** One GFM table row: pipes split cells, a backslash keeps a literal pipe, unmatched cells pad to the header. */
const rowCells = (line: string): ReadonlyArray<string> => {
  const cells: Array<string> = []
  let cell = ''
  let escaped = false
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  for (const character of trimmed) {
    if (escaped) {
      cell += character === '|' ? '|' : `\\${character}`
      escaped = false
      continue
    }
    if (character === '\\') {
      escaped = true
      continue
    }
    if (character === '|') {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += character
  }
  cells.push((escaped ? `${cell}\\` : cell).trim())
  return cells
}

const alignOf = (cell: string): Align => {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  return left && right ? 'center' : right ? 'right' : 'left'
}

/** The `| :--- | ---: |` row that turns the line above into a table, with the same column count. */
const isDelimiter = (line: string, columns: number): boolean => {
  if (columns > 1 && !line.includes('|')) return false
  const cells = rowCells(line)
  return cells.length === columns && cells.every(cell => delimiterCell.test(cell))
}

/**
 * Splits Markdown into blocks. An unclosed fence (a code block still streaming) runs to the end, so a partial answer
 * draws as code instead of jumping between shapes as it arrives; `open` marks it so a diagram waits for its closing
 * fence.
 */
export const parseBlocks = (source: string): ReadonlyArray<Block> => {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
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
      let closed = false
      index += 1
      while (index < lines.length) {
        if ((lines[index] ?? '').trim().startsWith(marker)) {
          closed = true
          break
        }
        body.push(lines[index] ?? '')
        index += 1
      }
      const code = { _tag: 'Code' as const, language: opened[2] ?? '', text: body.join('\n') }
      blocks.push(closed ? code : { ...code, open: true })
      index += 1
      continue
    }
    if (line.includes('|') && index + 1 < lines.length) {
      const header = rowCells(line)
      const delimiter = lines[index + 1] ?? ''
      if (header.length > 0 && isDelimiter(delimiter, header.length)) {
        flush()
        const align = rowCells(delimiter).map(alignOf)
        const rows: Array<ReadonlyArray<string>> = []
        index += 2
        while (index < lines.length) {
          const row = lines[index] ?? ''
          if (row.trim() === '' || !row.includes('|')) break
          const cells = rowCells(row)
          rows.push(header.map((_, column) => cells[column] ?? ''))
          index += 1
        }
        blocks.push({ _tag: 'Table', header, align, rows })
        continue
      }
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

export const codeSpan = css.class({
  paddingBlock: 'px',
  $raw: { paddingInline: '5px' },
  borderRadius: 'xs',
  backgroundColor: 'bg-muted',
  fontFamily: 'mono',
  fontSize: 'code',
})

export const headingStyle = css.class({ fontWeight: 'semibold' })
export const topHeadingStyle = css.class({ fontWeight: 'semibold', fontSize: 'heading' })

/** A fenced block, hairline and all: the bar above the code shares the frame's border, so the two read as one block. */
export const codeFrame = css.class({
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'lg',
  backgroundColor: 'bg-code',
  overflow: 'hidden',
})

/** The bar over a code block: its language on the left, its copy button on the right. */
export const codeBar = css.class({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
  paddingBlock: 0.5,
  paddingInline: 1,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: '2xs',
})

export const codeBlock = css.class({
  paddingBlock: 1.5,
  paddingInline: 1.75,
  overflowX: 'auto',
  fontFamily: 'mono',
  fontSize: 'sm',
  lineHeight: 'code',
  '& code': { font: 'inherit' },
})

export const linkStyle = css.class({
  color: 'accent-ink',
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
  '& code': { color: 'inherit' },
})

/**
 * A table's frame: the scroller below it stays inside the prose column, and a table wider than the column fades at this
 * frame's right edge, so a phone reads "there is more" instead of "the table stops here".
 */
export const tableFrame = css.class({
  position: 'relative',
  maxWidth: '100%',
  '&::after': {
    content: '""',
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: '20px',
    pointerEvents: 'none',
    $raw: { backgroundImage: 'linear-gradient(to right, transparent, var(--mao-color-bg))' },
  },
})

export const tableScroll = css.class({
  maxWidth: '100%',
  overflowX: 'auto',
  phone: { fontSize: 'sm' },
})

export const tableStyle = css.class({
  borderCollapse: 'collapse',
  width: 'max-content',
  minWidth: '100%',
  fontSize: 'sm',
  lineHeight: 'code',
})

const cellBase = {
  paddingBlock: 0.75,
  paddingInline: 1.25,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  verticalAlign: 'top',
} as const

export const cell = {
  left: css.class(cellBase, { textAlign: 'left' }),
  center: css.class(cellBase, { textAlign: 'center' }),
  right: css.class(cellBase, { textAlign: 'right' }),
}

const headerBase = { ...cellBase, color: 'fg-muted', fontWeight: 'medium', borderBottomColor: 'border-strong' } as const

export const headerCell = {
  left: css.class(headerBase, { textAlign: 'left' }),
  center: css.class(headerBase, { textAlign: 'center' }),
  right: css.class(headerBase, { textAlign: 'right' }),
}

/** The container `markdownView` draws into: block spacing, lists, quotes and tables. */
export const prose = css.class({
  overflowWrap: 'anywhere',
  '& > *': { margin: 0, marginBottom: 1.5 },
  '& > :last-child': { marginBottom: 0 },
  '& ul, & ol': { $raw: { paddingLeft: '22px' } },
  '& li + li': { marginTop: 0.25 },
  '& blockquote': { paddingLeft: 1.5, borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: 'border-strong', color: 'fg-muted' },
})

type LinkTarget = { readonly _tag: 'External'; readonly href: string } | { readonly _tag: 'Path'; readonly path: string } | { readonly _tag: 'Blocked' }

/**
 * Only `http(s)` becomes a link. A relative path is a workspace file (kept as inert code until the shell has a file
 * view), and any other scheme (`javascript:`, `data:`, `file:`) is refused rather than drawn as a dead or active link.
 */
export const linkTarget = (raw: string): LinkTarget => {
  const url = raw.trim()
  if (httpUrl.test(url)) {
    try {
      new URL(url)
      return { _tag: 'External', href: url }
    } catch {
      return { _tag: 'Blocked' }
    }
  }
  if (url === '' || url.startsWith('#') || url.startsWith('//') || scheme.test(url)) return { _tag: 'Blocked' }
  return { _tag: 'Path', path: url }
}

export const linkToken = /^\[([^\]\n]*)\]\(([^()\s]+)(?:\s+"[^"]*")?\)$/
export const inlineToken = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]*\]\([^()\s]+(?:\s+"[^"]*")?\))/

const frameDocument = (body: string): string =>
  `<!doctype html><meta charset="utf-8">` +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">` +
  `<style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center}pre{box-sizing:border-box;margin:0;padding:12px;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere;font:13px ui-monospace,monospace}svg{--pele-bg:Canvas;--pele-fg:CanvasText;--pele-line:CanvasText;--pele-surface:color-mix(in srgb,Canvas 94%,CanvasText);--pele-surface-alt:color-mix(in srgb,Canvas 88%,CanvasText)}</style>` +
  body

/** A diagram's sandboxed frame: its readable source first, the rendered SVG once `pele` loads (never in the page). */
export class MermaidDocument {
  static code(source: string): string {
    const escaped = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return frameDocument(`<pre><code>${escaped}</code></pre>`)
  }

  static async diagram(source: string): Promise<string | null> {
    try {
      const { renderAsync } = await import('pele/lazy')
      const { svg } = await renderAsync(source, { links: false, images: false })
      return frameDocument(svg)
    } catch {
      // Unsupported or malformed diagrams, or a missing chunk, leave the readable source in place.
      return null
    }
  }
}
