import { Component, Mount } from '@effect/ui'
import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import {
  type Block,
  cell,
  codeBlock,
  codeSpan,
  headerCell,
  headingStyle,
  inlineToken,
  linkStyle,
  linkTarget,
  linkToken,
  MermaidDocument,
  parseBlocks,
  tableScroll,
  tableStyle,
  topHeadingStyle,
} from '../markdown-blocks.ts'

/**
 * Markdown as Effect UI elements, for a `prose` container (`markdown-blocks.ts`): paragraphs, headings, lists, quotes,
 * code, tables, safe links and diagrams, drawn as elements and never as `innerHTML`. The same parser and classes as
 * the Foldkit renderer, so an answer reads the same on either host.
 */

/** The rendered diagram replaces the frame's source once `pele` loads; it never enters the page document itself. */
export const MermaidDiagram = Mount.make('MarkdownMermaidDiagram', { args: { source: Schema.String } }, (element: Element, { source }) =>
  Effect.promise(() => MermaidDocument.diagram(source)).pipe(
    Effect.tap(html =>
      Effect.sync(() => {
        if (html !== null && element instanceof HTMLIFrameElement) element.srcdoc = html
      }),
    ),
  ),
)

const frameStyle = {
  display: 'block',
  width: '100%',
  height: '320px',
  border: 'none',
  borderRadius: '8px',
  backgroundColor: 'var(--mao-color-bg-code)',
}

/** Inline code, `**strong**` and safe links; everything else stays text, so a payload in the answer stays text. */
const inline = <Msg>(h: Html.H<Msg>, text: string, links = true): View.Children<Msg> =>
  text
    .split(inlineToken)
    .filter(piece => piece !== '')
    .flatMap(piece => {
      if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) return [h.code.class(codeSpan).children(piece.slice(1, -1))]
      if (piece.length > 4 && piece.startsWith('**') && piece.endsWith('**')) return [h.strong.children(piece.slice(2, -2))]
      const link = links ? linkToken.exec(piece) : null
      if (link === null) return [piece]
      const label = inline(h, link[1] ?? '', false)
      const target = linkTarget(link[2] ?? '')
      if (target._tag === 'External')
        return [
          h.a
            .attr('href', target.href)
            .attr('target', '_blank')
            .attr('rel', 'noopener')
            .class(linkStyle)
            .children(...label),
        ]
      if (target._tag === 'Path')
        return [
          h.code
            .class(codeSpan)
            .attr('data-file-path', target.path)
            .children(...label),
        ]
      return label
    })

const table = <Msg>(h: Html.H<Msg>, item: Extract<Block, { _tag: 'Table' }>) =>
  h.div
    .class(tableScroll)
    .attr('data-markdown-table', 'scroll')
    .children(
      h.table.class(tableStyle).children(
        h.thead.children(
          h.tr.children(
            ...item.header.map((text, column) => {
              const align = item.align[column] ?? 'left'
              return h.th
                .class(headerCell[align])
                .attr('data-align', align)
                .children(...inline(h, text))
            }),
          ),
        ),
        h.tbody.children(
          ...item.rows.map(row =>
            h.tr.children(
              ...row.map((text, column) => {
                const align = item.align[column] ?? 'left'
                return h.td
                  .class(cell[align])
                  .attr('data-align', align)
                  .children(...inline(h, text))
              }),
            ),
          ),
        ),
      ),
    )

const block = <Msg>(h: Html.H<Msg>, item: Block) => {
  switch (item._tag) {
    case 'Paragraph':
      return h.p.children(...inline(h, item.text))
    case 'Heading':
      return h.p.class(item.level === 1 ? topHeadingStyle : headingStyle).children(...inline(h, item.text))
    case 'List':
      return (item.ordered ? h.ol : h.ul).children(...item.items.map(entry => h.li.children(...inline(h, entry))))
    case 'Code':
      return item.language.toLowerCase() === 'mermaid' && item.open !== true
        ? h.iframe
            .key(`mermaid:${item.text}`)
            .style(frameStyle)
            .attr('title', 'Diagram')
            .attr('sandbox', '')
            .attr('referrerpolicy', 'no-referrer')
            .attr('data-mermaid', 'ready')
            .attr('srcdoc', MermaidDocument.code(item.text))
            .onMount(MermaidDiagram({ source: item.text }).pipe(Mount.map(() => Component.noop)))
        : h.pre.class(codeBlock).attr('data-language', item.language).children(h.code.children(item.text))
    case 'Quote':
      return h.blockquote.children(...inline(h, item.text))
    case 'Table':
      return table(h, item)
  }
}

/** Markdown as elements, for a `prose` container. */
export const markdownNodes = <Msg>(h: Html.H<Msg>, source: string) => parseBlocks(source).map(item => block(h, item))
