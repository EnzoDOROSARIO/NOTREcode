import { Mount } from '@effect/ui'
import { Effect, Schema } from 'effect'

/**
 * Mermaid diagrams in a sandboxed frame (`<iframe sandbox srcdoc>`), the one renderer every web view draws them with (the
 * chat's closed fences, a plugin's anatomy): the frame starts on the diagram's readable source and the rendered SVG
 * replaces it once `pele` loads. When it cannot (an unsupported or malformed diagram, a missing chunk), the source stays.
 * The diagram never enters the page document itself.
 */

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

/**
 * `pele`'s renderer or its chunk refusing a diagram: the frame keeps the source it already draws, which is the fallback
 * `MermaidDocument.diagram` answers `null` for, so the diagram is never a reason to lose the view around it.
 */
class DiagramRenderFailed extends Schema.TaggedError<DiagramRenderFailed>()('DiagramRenderFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The rendered diagram replaces the frame's source once `pele` loads. */
export const MermaidDiagram = Mount.make('MermaidDiagram', { args: { source: Schema.String } }, (element: Element, { source }) =>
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
