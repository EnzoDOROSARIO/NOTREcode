import { Schema } from 'effect'
import * as CustomElement from 'foldkit/customElement'
import type { Html, HtmlBuilder } from 'foldkit/html'

const frameDocument = (body: string): string =>
  `<!doctype html><meta charset="utf-8">` +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">` +
  `<style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center}pre{box-sizing:border-box;margin:0;padding:12px;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere;font:13px ui-monospace,monospace}svg{--pele-bg:Canvas;--pele-fg:CanvasText;--pele-line:CanvasText;--pele-surface:color-mix(in srgb,Canvas 94%,CanvasText);--pele-surface-alt:color-mix(in srgb,Canvas 88%,CanvasText)}</style>` +
  body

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

const MermaidFence = CustomElement.define({ tag: 'mao-mermaid-fence', properties: { source: Schema.String }, events: {} })
const registry = globalThis.customElements

if (registry && !registry.get(MermaidFence.tag)) {
  // The fence's DOM lifetime, not the thread model, owns rendering. Never insert SVG into the parent document.
  registry.define(
    MermaidFence.tag,
    class extends HTMLElement {
      #source = ''

      get source() {
        return this.#source
      }

      set source(source: string) {
        this.#source = source
        if (this.isConnected) void this.#render()
      }

      connectedCallback() {
        void this.#render()
      }

      async #render() {
        const source = this.#source
        const html = await MermaidDocument.diagram(source)
        if (html === null || !this.isConnected || source !== this.#source) return
        const frame = this.firstElementChild
        if (frame instanceof HTMLIFrameElement) frame.srcdoc = html
      }
    },
  )
}

export const mermaidFence = <Message>(source: string, h: HtmlBuilder<Message>): Html => {
  const fence = MermaidFence.withMessage(h)
  return fence(
    [fence.Source(source)],
    [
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
          h.Sandbox(''),
          h.Attribute('referrerpolicy', 'no-referrer'),
          h.DataAttribute('mermaid', 'ready'),
          h.Srcdoc(MermaidDocument.code(source)),
        ],
        [],
      ),
    ],
  )
}
