// HTML and Mermaid cards in the conversation (timeline.card:artifacts.put), reimplementing @dshfiles/html-render's
// sandboxed page card and @dshfiles/mermaid-diagrams' lazily loaded renderer (MIT, React). An agent shows a page or a
// diagram by storing it with artifacts.put (`text` + `mediaType: "text/html"` or `"text/vnd.mermaid"`); the card under
// that tool row draws it in a sandboxed frame: an opaque origin that cannot reach the page, the kernel or the user's
// cookies. HTML gets no network at all; a diagram may load only the pinned Mermaid build, and shows its source until
// (or unless) that loads. Any other artifact draws nothing here.
export default api => effectUi(api)

const mermaidModule = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs'

const kindOf = stored => {
  const type = stored.mediaType.split(';')[0].trim().toLowerCase()
  const name = (stored.name ?? '').toLowerCase()
  if (type === 'text/html' || name.endsWith('.html')) return 'html'
  if (type === 'text/vnd.mermaid' || name.endsWith('.mmd') || name.endsWith('.mermaid')) return 'mermaid'
  return null
}

const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** The page's tokens an HTML card inherits, with the system colours that stand in when the page cannot be read. */
const themeFallbacks = {
  '--notre-color-bg': 'Canvas',
  '--notre-color-bg-raised': 'Canvas',
  '--notre-color-bg-muted': 'Canvas',
  '--notre-color-fg': 'CanvasText',
  '--notre-color-fg-muted': 'GrayText',
  '--notre-color-border': 'ButtonBorder',
  '--notre-color-border-strong': 'ButtonBorder',
  '--notre-color-accent': 'Highlight',
  '--notre-color-accent-subtle': 'Canvas',
  '--notre-color-success': 'CanvasText',
  '--notre-color-warning': 'CanvasText',
  '--notre-color-danger': 'CanvasText',
  '--notre-font-sans': 'system-ui, sans-serif',
  '--notre-font-mono': 'ui-monospace, monospace',
}

/**
 * The tokens the page painted, read once when the card draws. A frame is its own document, so it gets them as values
 * (the page's `--notre-*` custom properties do not cross the boundary); under `:where(body)` its own CSS still wins.
 */
const themeDocument = () => {
  const root = globalThis.document?.documentElement
  const style = root === undefined ? undefined : globalThis.getComputedStyle(root)
  const declarations = Object.entries(themeFallbacks)
    .map(([name, fallback]) => `${name}: ${style?.getPropertyValue(name).trim() || fallback}`)
    .join(';')
  const scheme = root?.dataset['scheme'] ?? 'light dark'
  return (
    `<style>:root{${declarations}}html{color-scheme:${scheme}}` +
    `:where(body){margin:0;background:var(--notre-color-bg);color:var(--notre-color-fg);font:14px var(--notre-font-sans)}</style>`
  )
}

const htmlDocument = source =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">${themeDocument()}${source}`
const mermaidDocument = source =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; font-src data:">` +
  `<style>body{margin:0;font:14px system-ui;display:flex;justify-content:center}pre{white-space:pre-wrap;color:#555}</style>` +
  `<pre class="mermaid">${escape(source)}</pre>` +
  `<script type="module">import m from '${mermaidModule}';m.initialize({startOnLoad:false,securityLevel:'strict'});await m.run({querySelector:'.mermaid'})</script>`

const figureStyle = { margin: '4px 0 8px', border: '1px solid var(--notre-color-border)', borderRadius: 'var(--notre-radius-lg, 6px)', overflow: 'hidden' }
const headerStyle = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '4px 8px' }
const frameStyle = kind => ({
  display: 'block',
  width: '100%',
  height: kind === 'html' ? '360px' : '320px',
  border: 'none',
  background: 'var(--notre-color-bg)',
})
const captionStyle = {
  padding: '0',
  fontSize: '12px',
  color: 'var(--notre-color-fg-muted)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
const controlStyle = {
  flex: 'none',
  minHeight: '44px',
  minWidth: '44px',
  padding: '0 12px',
  font: 'inherit',
  fontSize: '12px',
  color: 'inherit',
  cursor: 'pointer',
  borderRadius: 'var(--notre-radius-md, 4px)',
  border: '1px solid var(--notre-color-border)',
  background: 'transparent',
}
/** The expanded card covers the page, and the frame fills it below the same header row. */
const overlayStyle = {
  position: 'fixed',
  inset: '0',
  zIndex: '100',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '8px',
  background: 'var(--notre-color-bg)',
  color: 'var(--notre-color-fg)',
}
const fullFrameStyle = kind => ({
  ...frameStyle(kind),
  flex: '1 1 auto',
  height: 'auto',
  minHeight: '0',
  border: '1px solid var(--notre-color-border)',
  borderRadius: 'var(--notre-radius-md, 4px)',
})
const caption = card => `${card.title}${card.truncated ? ' (shortened to 200 000 characters)' : ''}`

/** The card's shapes, and its one read: the artifact the tool row stored, as `{ card }` (null for no card) or `{ error }`. */
const cards = api => {
  const { Schema, Effect } = api
  const Stored = Schema.Struct({ id: Schema.String, mediaType: Schema.String, name: Schema.NullOr(Schema.String) })
  const decodeStored = Schema.decodeUnknownOption(Stored)
  const Page = Schema.Struct({ messages: Schema.Array(Schema.Struct({ parts: Schema.Array(Schema.Unknown) })) })
  const decodePage = Schema.decodeUnknownOption(Page)
  const ResultPart = Schema.Struct({ _tag: Schema.Literal('ToolResult'), callId: Schema.String, output: Schema.Unknown, isError: Schema.Boolean })
  const decodeResultPart = Schema.decodeUnknownOption(ResultPart)
  const Read = Schema.Struct({ text: Schema.NullOr(Schema.String), truncated: Schema.Boolean })
  const decodeRead = Schema.decodeUnknownOption(Read)
  const Kind = Schema.Literals(['html', 'mermaid'])
  const Card = Schema.Struct({ kind: Kind, title: Schema.String, source: Schema.String, truncated: Schema.Boolean })
  const State = Schema.Struct({ card: Schema.NullOr(Card), error: Schema.NullOr(Schema.String), fullScreen: Schema.Boolean })

  const storedFor = (threadId, callId) =>
    Effect.map(api.invoke('messages.list', { thread: threadId, order: 'desc', limit: 200 }), output => {
      const page = decodePage(output)
      if (page._tag === 'None') return null
      for (const message of page.value.messages)
        for (const part of message.parts) {
          const result = decodeResultPart(part)
          if (result._tag === 'Some' && result.value.callId === callId && !result.value.isError) {
            const stored = decodeStored(result.value.output)
            return stored._tag === 'Some' ? stored.value : null
          }
        }
      return null
    })

  const cardFor = (threadId, callId) =>
    Effect.gen(function* () {
      const stored = yield* storedFor(threadId, callId)
      const kind = stored === null ? null : kindOf(stored)
      if (stored === null || kind === null) return { card: null }
      const read = decodeRead(yield* api.invoke('artifacts.get', { id: stored.id, include: 'text', maxChars: 200_000 }))

      if (read._tag === 'None' || read.value.text === null) return { card: null }
      return { card: { kind, title: stored.name ?? (kind === 'html' ? 'Page' : 'Diagram'), source: read.value.text, truncated: read.value.truncated } }
    }).pipe(Effect.catch(error => Effect.succeed({ error: `${error?.message ?? 'The card could not be read'}. Reload the thread to retry.` })))

  return { Card, State, cardFor }
}

const effectUi = api => {
  const { Schema, Effect } = api
  const { Card, State, cardFor } = cards(api)
  const Message = api.ui.UiSchema.TaggedEnum({ Loaded: { card: Schema.NullOr(Card) }, Failed: { error: Schema.String }, Fullscreen: { open: Schema.Boolean } })
  const Events = api.ui.UiSchema.TaggedEnum({})

  class Load extends api.ui.Command.Service()('artifact-card/Load', { args: {}, success: Message }) {}
  const load = Load.toLayer(
    Effect.succeed(() =>
      api.params.use(params =>
        Effect.map(cardFor(params.threadId ?? '', params.callId ?? ''), result =>
          'error' in result ? Message.Failed({ error: result.error }) : Message.Loaded({ card: result.card }),
        ),
      ),
    ),
  )

  const frameOf = (h, card) =>
    h.iframe
      .attr('aria-label', card.title)
      .attr('sandbox', 'allow-scripts')
      .attr('srcdoc', card.kind === 'html' ? htmlDocument(card.source) : mermaidDocument(card.source))

  const View = api.html.Html.component({ name: 'ArtifactCard', model: State, message: Message, events: Events }).make({
    init: $ => $.set({ card: null, error: null, fullScreen: false }).run(Load.make()),
    update: {
      Loaded: ($, { card }) => $.evolve({ card, error: null, fullScreen: false }),
      Failed: ($, { error }) => $.evolve({ error }),
      Fullscreen: ($, { open }) => $.evolve({ fullScreen: open }),
    },
    view: (h, state) => {
      const card = state.card
      if (card === null)
        return state.error === null
          ? h.span.attr('data-artifact-card', 'none')
          : h.p.attr('role', 'alert').attr('data-artifact-card', 'failed').children(state.error)
      const captionNode = h.figcaption.style(captionStyle).children(caption(card))
      return h.div.children(
        h.figure
          .attr('data-artifact-card', card.kind)
          .style(figureStyle)
          .children(
            h.div.style(headerStyle).children(
              captionNode,
              h.button
                .attr('type', 'button')
                .attr('data-artifact-open-fullscreen', '')
                .on('click', Message.Fullscreen({ open: true }))
                .style(controlStyle)
                .children('Open full screen'),
            ),
            ...(state.fullScreen ? [] : [frameOf(h, card).style(frameStyle(card.kind))]),
          ),
        ...(state.fullScreen
          ? [
              h.div
                .attr('data-artifact-fullscreen', '')
                .attr('role', 'dialog')
                .attr('aria-modal', 'true')
                .attr('aria-label', card.title)
                .style(overlayStyle)
                .children(
                  h.div.style({ ...headerStyle, padding: '0' }).children(
                    captionNode,
                    h.button
                      .attr('type', 'button')
                      .attr('data-artifact-close-fullscreen', '')
                      .on('click', Message.Fullscreen({ open: false }))
                      .style(controlStyle)
                      .children('Close full screen'),
                  ),
                  frameOf(h, card).style(fullFrameStyle(card.kind)),
                ),
            ]
          : []),
      )
    },
  })
  return { component: View.pipe(api.ui.Component.provide([load])), events: Events }
}
