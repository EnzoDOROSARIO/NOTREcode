import { pondResolution, type PondMessage, type PondStatus } from '../vendor/dshfiles-stage/pond-protocol.ts'
import { frameRateFor, watchMotion } from './motion-gate.ts'

/**
 * The koi swimming: koipond's WebGL water, fish and pads (`../vendor/koipond`, MIT) drawn by one worker on an
 * `OffscreenCanvas`, ported from dshfiles `ui-styles/src/pond-stage.ts` (MIT). The canvas is bounded (`pondResolution`:
 * ~0.9 megapixels at most, scaled up by the page), the worker draws at most `frameRate` frames a second (`frameRateFor`: 24 for this WebGL pond) and none
 * while `watchMotion` holds it. A browser without WebGL2 on hardware, or one losing the context, keeps the still picture.
 * Purely decorative: no pointer, scroll or keyboard listeners.
 */
export const animatePond = (options: {
  readonly host: HTMLElement
  readonly before: Element
  readonly onCanvas: (drawing: boolean) => void
  /** The cap the person picked (`web.theme.fps`); none, the pond's own. */
  readonly frameRate: number | undefined
}): (() => void) | undefined => {
  const fps = frameRateFor({ stage: 'webgl', chosen: options.frameRate })
  const canvas = document.createElement('canvas')
  if (typeof canvas.transferControlToOffscreen !== 'function' || typeof Worker !== 'function') return undefined
  canvas.dataset['themeSceneCanvas'] = 'koi-pond'
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'none' })
  const offscreen = canvas.transferControlToOffscreen()
  const worker = new Worker(new URL('../vendor/dshfiles-stage/pond-worker.ts', import.meta.url), { type: 'module', name: 'maocode-koi-pond' })
  let live = true
  const post = (message: PondMessage, transfer: Transferable[] = []) => {
    if (live) worker.postMessage(message, transfer)
  }
  let size = ''
  const place = () => {
    const [width, height] = pondResolution(globalThis.innerWidth, globalThis.innerHeight)
    const next = `${width}:${height}`
    if (next === size) return
    size = next
    post({ type: 'size', width, height })
  }
  const stopWatching = watchMotion(moving => post({ type: 'rate', fps: moving ? fps : 0 }))
  const stop = () => {
    if (!live) return
    live = false
    stopWatching()
    globalThis.removeEventListener('resize', place)
    worker.terminate()
    canvas.remove()
    options.onCanvas(false)
  }
  worker.addEventListener('message', ({ data }: MessageEvent<PondStatus>) => {
    if (data === 'unavailable') return stop()
    canvas.style.display = 'block'
    options.onCanvas(true)
  })
  worker.addEventListener('error', event => {
    event.preventDefault()
    stop()
  })
  options.host.insertBefore(canvas, options.before)
  post({ type: 'canvas', canvas: offscreen }, [offscreen])
  place()
  globalThis.addEventListener('resize', place)
  return stop
}
