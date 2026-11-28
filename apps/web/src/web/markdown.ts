import { type Block, parseBlocks } from '@maocode/docklayout/markdown'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from './design/css.ts'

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
