import { Component, Mount } from '@effect/ui'
import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { Mentions, type MentionSpan } from '@maocode/runtime-contracts/mention-tokens'
import { copyText } from '@maocode/web-plugin/clipboard'
import { srOnly } from '../design/common.ts'
import { type InlineRef, InlineRefs } from '../inline-refs.ts'
import {
  type Block,
  cell,
  codeBar,
  codeBlock,
  codeFrame,
  codeSpan,
  headerCell,
  headingStyle,
  linkStyle,
  linkTarget,
  MermaidDocument,
  parseBlocks,
  tableFrame,
  tableScroll,
  tableStyle,
  topHeadingStyle,
} from '../markdown-blocks.ts'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * Markdown as Effect UI elements, for a `prose` container (`markdown-blocks.ts`): paragraphs, headings, lists, quotes,
 * code, tables, safe links and diagrams, drawn as elements and never as `innerHTML`.
 */

/**
 * `pele`'s renderer or its chunk refusing a diagram: the frame keeps the source it already draws, which is the fallback
 * `MermaidDocument.diagram` answers `null` for, so the diagram is never a reason to lose the message around it.
 */
class DiagramRenderFailed extends Schema.TaggedError<DiagramRenderFailed>()('DiagramRenderFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The rendered diagram replaces the frame's source once `pele` loads; it never enters the page document itself. */
export const MermaidDiagram = Mount.make('MarkdownMermaidDiagram', { args: { source: Schema.String } }, (element: Element, { source }) =>
  Effect.tryPromise({
    try: () => MermaidDocument.diagram(source),
    catch: cause => new DiagramRenderFailed({ message: `the diagram could not be drawn (${String(cause)})`, hint: 'reload the page' }),
  }).pipe(
    // A mount has no failure channel: the source the frame already shows is the recovery, and only this tag is caught.
    Effect.catchTag('DiagramRenderFailed', () => Effect.succeed(null)),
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

/** The words a copy leaves behind: the button says it happened, and its live region says it to a screen reader. */
const said = (frame: Element, button: string, status: string) => {
  const control = frame.querySelector('[data-copy-code]')
  const region = frame.querySelector('[data-copy-status]')
  if (control instanceof HTMLElement) control.textContent = button
  if (region instanceof HTMLElement) region.textContent = status
}

/** The code a block holds, which is exactly what its copy hands over: the text under the `pre`, never its fence. */
const codeOf = (frame: Element): string => frame.querySelector('pre code')?.textContent ?? ''

/**
 * Every code block's copy button, answered by one listener delegated from the document: the timeline redraws on each
 * token that arrives, so a handler bound to a button leaves with the render that drew it, while a click always lands on
 * the block the page shows now. Only the button copies — a click on the code itself is how a person selects part of it.
 * Refused copies get their recovery in the same live region.
 */
let copying = false
const listenForCopies = (document: Document) => {
  if (copying) return
  copying = true
  document.addEventListener('click', event => {
    const clicked = event.target
    if (!(clicked instanceof Element)) return
    const button = clicked.closest('[data-copy-code]')
    const frame = button?.closest('[data-markdown-code]')
    if (frame === null || frame === undefined) return
    Effect.runFork(
      copyText(codeOf(frame)).pipe(
        Effect.tap(copied => Effect.sync(() => said(frame, copied ? 'Copied' : 'Copy', copied ? 'Copied' : 'Select the code and copy it by hand.'))),
      ),
    )
  })
}

/**
 * How the page draws what a message names (`markdown-blocks.ts` `InlineRef`): a `<scheme>:<value>` token as the items a
 * plugin put in `markdown.inline:<scheme>` (`null` when none did: the text stays), and an image as its preview's
 * trigger around `label`. Without it, refs are plain text and code, as anywhere Markdown is drawn without a thread.
 */
export interface MarkdownRefs<Msg> {
  readonly token: (token: Extract<InlineRef, { _tag: 'Token' }>) => View.Children<Msg> | null
  readonly image: (image: Extract<InlineRef, { _tag: 'Image' }>, label: View.Children<Msg>) => View.Children<Msg>
  /** An `@kind:target` mention in the text, as the chip the composer drew it with; without it the token stays text. */
  readonly mention?: (span: MentionSpan) => View.Children<Msg>[number]
}

/** One ref drawn by `refs`, around what the text showed for it (`shown`): an unclaimed token keeps `shown`. */
const refNode = <Msg>(refs: MarkdownRefs<Msg>, ref: InlineRef, shown: View.Children<Msg>): View.Children<Msg> =>
  ref._tag === 'Image' ? refs.image(ref, shown) : (refs.token(ref) ?? shown)

const bareNodes = <Msg>(text: string, refs: MarkdownRefs<Msg>): View.Children<Msg> =>
  text.split(InlineRefs.bare).flatMap<View.Children<Msg>[number]>((part, index) => {
    if (part === '') return []
    // `split` puts the captured refs at the odd indexes.
    const ref = index % 2 === 1 ? InlineRefs.of(part) : null
    return ref === null ? [part] : refNode(refs, ref, [part])
  })

/**
 * Plain text with its mentions and bare refs drawn (`refs`): `@thread:t1`, `jj:kxqp`, `shots/a.png`. A person's message
 * and the text of an answer are drawn with this, so a mention reads as the same chip in both.
 */
export const refNodes = <Msg>(text: string, refs: MarkdownRefs<Msg> | undefined): View.Children<Msg> => {
  if (refs === undefined) return [text]
  const mention = refs.mention
  if (mention === undefined) return bareNodes(text, refs)
  const pieces: Array<View.Children<Msg>[number]> = []
  let at = 0
  for (const span of Mentions.spans(text)) {
    pieces.push(...bareNodes(text.slice(at, span.start), refs), mention(span))
    at = span.end
  }
  pieces.push(...bareNodes(text.slice(at), refs))
  return pieces
}

/** Inline code, `**strong**` and safe links; everything else stays text, so a payload in the answer stays text. */
const inline = <Msg>(h: Html.H<Msg>, text: string, refs: MarkdownRefs<Msg> | undefined, links = true): View.Children<Msg> =>
  text
    .split(InlineRefs.inline)
    .filter(piece => piece !== '')
    .flatMap<View.Children<Msg>[number]>(piece => {
      if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) {
        const code = h.code.class(codeSpan).children(piece.slice(1, -1))
        const ref = refs === undefined ? null : InlineRefs.of(piece.slice(1, -1))
        return refs === undefined || ref === null ? [code] : refNode(refs, ref, [code])
      }
      if (piece.length > 4 && piece.startsWith('**') && piece.endsWith('**')) return [h.strong.children(piece.slice(2, -2))]
      const link = links ? InlineRefs.link.exec(piece) : null
      if (link === null) return refNodes(piece, refs)
      const label = inline(h, link[1] ?? '', undefined, false)
      const image = refs === undefined ? null : InlineRefs.imageOf(link[2] ?? '')
      if (refs !== undefined && image !== null) return refs.image(image, label)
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

/** A fenced block: its language and its copy button in a bar, the code below, one frame around both. */
const codeFrameOf = <Msg>(h: Html.H<Msg>, item: Extract<Block, { _tag: 'Code' }>) =>
  h.div
    .class(codeFrame)
    .attr('data-markdown-code', 'copy')
    .children(
      h.div
        .class(codeBar)
        .children(
          h.span.attr('data-code-language', '').children(item.language),
          h.button.class(buttonClasses.secondarySm).attr('type', 'button').attr('data-copy-code', '').attr('aria-label', 'Copy the code').children('Copy'),
        ),
      h.pre.class(codeBlock).attr('data-language', item.language).children(h.code.children(item.text)),
      h.span.class(srOnly).attr('role', 'status').attr('aria-live', 'polite').attr('data-copy-status', '').children(''),
    )

const table = <Msg>(h: Html.H<Msg>, item: Extract<Block, { _tag: 'Table' }>, refs: MarkdownRefs<Msg> | undefined) =>
  h.div
    .class(tableFrame)
    .attr('data-markdown-table-frame', '')
    .children(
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
                    .children(...inline(h, text, refs))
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
                      .children(...inline(h, text, refs))
                  }),
                ),
              ),
            ),
          ),
        ),
    )

const block = <Msg>(h: Html.H<Msg>, item: Block, refs: MarkdownRefs<Msg> | undefined) => {
  switch (item._tag) {
    case 'Paragraph':
      return h.p.children(...inline(h, item.text, refs))
    case 'Heading':
      return h.p.class(item.level === 1 ? topHeadingStyle : headingStyle).children(...inline(h, item.text, refs))
    case 'List':
      return (item.ordered ? h.ol : h.ul).children(...item.items.map(entry => h.li.children(...inline(h, entry, refs))))
    case 'Code':
      return item.language.toLowerCase() === 'mermaid' && item.open !== true
        ? h.iframe
            .key(`mermaid:${item.text}`)
            .style(frameStyle)
            .attr('aria-label', 'Diagram')
            .attr('sandbox', '')
            .attr('referrerpolicy', 'no-referrer')
            .attr('data-mermaid', 'ready')
            .attr('srcdoc', MermaidDocument.code(item.text))
            .onMount(MermaidDiagram({ source: item.text }).pipe(Mount.map(() => Component.noop)))
        : codeFrameOf(h, item)
    case 'Quote':
      return h.blockquote.children(...inline(h, item.text, refs))
    case 'Table':
      return table(h, item, refs)
  }
}

/** Markdown as elements, for a `prose` container; `refs` draws what the message names (revisions, images). */
export const markdownNodes = <Msg>(h: Html.H<Msg>, source: string, refs?: MarkdownRefs<Msg>) => {
  if (globalThis.document !== undefined) listenForCopies(globalThis.document)
  return parseBlocks(source).map(item => block(h, item, refs))
}
