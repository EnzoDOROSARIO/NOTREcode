import type { Message } from '../../../plugins/threads/src/contracts.ts'
import { type Codec, type PreviewHead, type Shape, Wire } from './wire.ts'

/**
 * The page `browser.ts` drives: it decodes one frame exactly as the web client does — the transport's own
 * `decodeServerFrame`, a browser `DecompressionStream` for a compressed candidate — and draws the newest messages into
 * a list, so the time it reports is the time a thread view would wait before its first rows are on screen.
 *
 * It is not the app: rows are plain elements, not Effect UI. The decode half is the real thing.
 */

const rows = 100

const isHead = (head: Message | PreviewHead): head is PreviewHead => 'p' in head

/** What a row shows, whichever shape delivered it: who and when on the left, the preview of its parts on the right. */
const previewOf = (head: Message | PreviewHead) =>
  isHead(head)
    ? head.p.map(part => part.p ?? part.t ?? part.u ?? '').join(' ')
    : head.parts
        .map(part => (part._tag === 'Text' ? part.text : part._tag === 'ToolCall' ? part.tool : part._tag === 'ToolResult' ? String(part.output) : ''))
        .join(' ')

const draw = (heads: ReadonlyArray<Message | PreviewHead>) => {
  const list = document.getElementById('list')
  if (list === null) return 0
  list.replaceChildren()
  const newest = heads.slice(-rows)
  for (const head of newest) {
    const row = document.createElement('div')
    row.className = 'row'
    const meta = document.createElement('span')
    meta.className = 'meta'
    meta.textContent = `${isHead(head) ? head.a : head.author.id} ${head.id}`
    const body = document.createElement('span')
    body.textContent = previewOf(head).slice(0, 400)
    row.append(meta, body)
    list.append(row)
  }
  return newest.length
}

declare global {
  interface Window {
    measure: (input: { readonly b64: string; readonly shape: Shape; readonly codec: Codec; readonly rounds: number }) => Promise<{
      readonly decodeMs: number
      readonly drawMs: number
      readonly paintMs: number
      readonly drawn: number
    }>
  }
}

window.measure = async input => {
  const bytes = Uint8Array.from(atob(input.b64), character => character.charCodeAt(0))
  const started = performance.now()
  const decoded = await Wire.decode({ shape: input.shape, codec: input.codec }, bytes)
  const decodeMs = performance.now() - started
  const drawStarted = performance.now()
  const drawn = draw(decoded.heads)
  const drawMs = performance.now() - drawStarted
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return { decodeMs, drawMs, paintMs: performance.now() - started, drawn }
}
