import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from './design/css.ts'

/** The block shapes the timeline draws: enough Markdown for model answers, drawn as elements (never `innerHTML`). */
type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | { readonly _tag: 'List'; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string }
  | { readonly _tag: 'Quote'; readonly text: string }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/
const bullet = /^\s*[-*+]\s+(.*)$/
const numbered = /^\s*\d+[.)]\s+(.*)$/
const heading = /^(#{1,6})\s+(.*)$/
const quote = /^>\s?(.*)$/

/**
 * Splits Markdown into blocks. An unclosed fence (a code block still streaming) runs to the end, so a partial answer
 * draws as code instead of jumping between shapes as it arrives.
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

const codeSpan = css.class({
  paddingBlock: 'px',
  $raw: { paddingInline: '5px' },
  borderRadius: 'xs',
  backgroundColor: 'bg-muted',
  fontFamily: 'mono',
  fontSize: 'code',
})

const headingStyle = css.class({ fontWeight: 'semibold' })
const topHeadingStyle = css.class({ fontWeight: 'semibold', fontSize: 'heading' })

const codeBlock = css.class({
  paddingBlock: 1.5,
  paddingInline: 1.75,
  overflowX: 'auto',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'lg',
  backgroundColor: 'bg-code',
  fontFamily: 'mono',
  fontSize: 'sm',
  lineHeight: 'code',
  '& code': { font: 'inherit' },
})

/** The container `markdownView` draws into: block spacing, lists and quotes. */
export const prose = css.class({
  overflowWrap: 'anywhere',
  '& > *': { margin: 0, marginBottom: 1.5 },
  '& > :last-child': { marginBottom: 0 },
  '& ul, & ol': { $raw: { paddingLeft: '22px' } },
  '& li + li': { marginTop: 0.25 },
  '& blockquote': { paddingLeft: 1.5, borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: 'border-strong', color: 'fg-muted' },
})

/** Inline code spans and `**strong**`; everything else stays text. */
const inline = <Message>(text: string, h: HtmlBuilder<Message>): ReadonlyArray<Html | string> =>
  text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)
    .filter(piece => piece !== '')
    .map(piece => {
      if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) return h.code([h.Class(codeSpan)], [piece.slice(1, -1)])
      if (piece.length > 4 && piece.startsWith('**') && piece.endsWith('**')) return h.strong([], [piece.slice(2, -2)])
      return piece
    })

const block = <Message>(item: Block, h: HtmlBuilder<Message>): Html => {
  switch (item._tag) {
    case 'Paragraph':
      return h.p([], inline(item.text, h))
    case 'Heading':
      return h.p([h.Class(item.level === 1 ? topHeadingStyle : headingStyle)], inline(item.text, h))
    case 'List':
      return (item.ordered ? h.ol : h.ul)(
        [],
        item.items.map(entry => h.li([], inline(entry, h))),
      )
    case 'Code':
      return h.pre([h.Class(codeBlock), h.DataAttribute('language', item.language)], [h.code([], [item.text])])
    case 'Quote':
      return h.blockquote([], inline(item.text, h))
  }
}

/** Markdown as elements, for a `prose` container. */
export const markdownView = <Message>(source: string, h: HtmlBuilder<Message>): ReadonlyArray<Html> => parseBlocks(source).map(item => block(item, h))
