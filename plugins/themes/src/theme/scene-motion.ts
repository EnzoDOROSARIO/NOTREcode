import { planScene, rasterizePlan, SceneCompileError } from '../vendor/dshfiles-stage/compile.ts'
import type { WorkerMessage } from '../vendor/dshfiles-stage/model.ts'
import { SceneView } from '../vendor/dshfiles-stage/view.ts'
import { frameRateFor, watchMotion } from './motion-gate.ts'

/** Rasterise again when the device scale drifts this far from the pictures', so they never look soft. */
const rescale = 1.15

const viewport = () => ({ width: globalThis.innerWidth, height: globalThis.innerHeight })
const pixelRatio = () => globalThis.devicePixelRatio || 1

/**
 * A scene moving on a canvas a worker draws, ported from dshfiles `ui-styles/src/scene-stage.ts` (MIT): drawn as an
 * animated image, Chrome re-rasterises the whole viewport-sized SVG on the CPU every frame (Snow Pines kept 1.5 cores
 * busy). The SVG is compiled once here (`../vendor/dshfiles-stage/compile.ts`: each moving part a picture, each CSS
 * animation a track of sampled values); the worker then places those pictures on an `OffscreenCanvas` at most
 * `frameRate` times a second (`frameRateFor`), off the page's main thread, and only while `watchMotion` lets it.
 *
 * Answers how to stop, or undefined where the browser has no `OffscreenCanvas` or the scene does not compile: the caller
 * keeps the resting picture.
 */
export const animateScene = async (options: {
  readonly host: HTMLElement
  readonly before: Element
  readonly name: string
  readonly svg: string
  readonly isLive: () => boolean
  readonly onDrawn: () => void
  /** The cap the person picked (`web.theme.fps`); none, a sprite scene's own. */
  readonly frameRate: number | undefined
}): Promise<(() => void) | undefined> => {
  const canvas = document.createElement('canvas')
  if (typeof canvas.transferControlToOffscreen !== 'function' || typeof Worker !== 'function') return undefined
  const plan = await planScene(options.svg, document).catch((error: unknown) => {
    const reason = error instanceof SceneCompileError ? error.message : String(error)
    console.warn(`The "${options.name}" theme shows a still picture: its scene could not move on a canvas (${reason}). Choose another theme for motion.`)
    return undefined
  })
  if (plan === undefined || !options.isLive()) return undefined
  canvas.dataset['themeSceneCanvas'] = options.name
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block' })
  const offscreen = canvas.transferControlToOffscreen()
  const worker = new Worker(new URL('../vendor/dshfiles-stage/worker.ts', import.meta.url), { type: 'module', name: `maocode-scene-${options.name}` })
  let live = true
  const post = (message: WorkerMessage, transfer: Transferable[] = []) => {
    if (live) worker.postMessage(message, transfer)
  }
  post({ type: 'canvas', canvas: offscreen }, [offscreen])
  options.host.insertBefore(canvas, options.before)
  let rastered = 0
  const raster = async (scale: number) => {
    rastered = scale
    const bitmaps = await rasterizePlan(plan, scale)
    if (!live || !options.isLive()) {
      for (const bitmap of bitmaps) bitmap.close()
      return false
    }
    post({ type: 'scene', model: plan.model, bitmaps }, bitmaps)
    return true
  }
  let frame = ''
  const place = () => {
    const size = viewport()
    const dpr = pixelRatio()
    const width = Math.max(1, Math.round(size.width * dpr))
    const height = Math.max(1, Math.round(size.height * dpr))
    const next = `${width}:${height}:${dpr}`
    if (next === frame) return
    frame = next
    post({ type: 'view', width, height, matrix: SceneView.view(plan.model.viewBox, size, { left: 0, top: 0 }, dpr) })
    const scale = SceneView.scale(plan.model.viewBox, size, dpr)
    if (rastered > 0 && (scale > rastered * rescale || scale < rastered / rescale)) void raster(scale)
  }
  place()
  let stopWatching: (() => void) | undefined
  const stop = () => {
    live = false
    stopWatching?.()
    globalThis.removeEventListener('resize', place)
    worker.terminate()
    canvas.remove()
  }
  if (!(await raster(SceneView.scale(plan.model.viewBox, viewport(), pixelRatio())))) {
    stop()
    return undefined
  }
  options.onDrawn()
  globalThis.addEventListener('resize', place)
  stopWatching = watchMotion(moving => post({ type: 'run', running: moving, frameRate: frameRateFor({ stage: 'sprites', chosen: options.frameRate }) }))
  return stop
}
