import type { Html, HtmlBuilder } from 'foldkit/html'

/**
 * A ```mermaid fence's frame. It is only built by the rich markdown chunk (`markdown-rich.ts`), which the thread loads
 * after the page, and its script is the pinned Mermaid build artifacts already uses
 * (`plugins/artifacts/ui/render-card.js` draws `text/vnd.mermaid` with it). The frame is an opaque origin: it cannot
 * reach the page, the kernel or a cookie. The document starts as the fence's source, so a failed download, a parse
 * error or a refused frame leaves the reader the code block instead of an empty box.
 */
const mermaidModule = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs'

/** The sandboxed document: strict Mermaid (no links, images or HTML labels), no network but the pinned build. */
export const mermaidDocument = (source: string): string => {
  const escaped = source.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return (
    `<!doctype html><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; font-src data:">` +
    `<style>html,body{margin:0;height:100%;}body{display:flex;align-items:center;justify-content:center;overflow:auto}pre{margin:0;padding:12px;font:13px ui-monospace,monospace;white-space:pre-wrap;overflow:auto;max-width:100%}svg{max-width:100%;height:auto}</style>` +
    `<pre class="mermaid">${escaped}</pre>` +
    `<script type="module">import m from '${mermaidModule}';m.initialize({startOnLoad:false,securityLevel:'strict'});await m.run({querySelector:'.mermaid'})</script>`
  )
}

/** The frame as an element: no `allow-same-origin`, so its script runs in an opaque origin. */
export const mermaidFence = <Message>(source: string, h: HtmlBuilder<Message>): Html =>
  h.iframe(
    [
      h.Style({
        display: 'block',
        width: '100%',
        height: '320px',
        border: 'none',
        borderRadius: '8px',
        backgroundColor: 'var(--mao-color-bg-code)',
      }),
      h.Title('Diagram'),
      h.Sandbox('allow-scripts'),
      h.Attribute('referrerpolicy', 'no-referrer'),
      h.DataAttribute('mermaid', 'ready'),
      h.Srcdoc(mermaidDocument(source)),
    ],
    [],
  )
