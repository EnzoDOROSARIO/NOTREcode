import { watchMotion } from '@notrecode/web-plugin/theme-scene'
import { sceneResolution } from '@notrecode/web-plugin/theme-scene-resolution'
import { planScene, rasterizePlan, SceneCompileError } from '../vendor/dshfiles-stage/compile.ts'
import type { WorkerMessage } from '../vendor/dshfiles-stage/model.ts'
import { SceneView } from '../vendor/dshfiles-stage/view.ts'

/** Rasterise again when the device scale drifts this far from the pictures', so they never look soft. */
const rescale = 1.15

const viewport = () => ({ width: globalThis.innerWidth, height: globalThis.innerHeight })

/**
 * The canvas's pixels for the window and the device pixels per CSS pixel they give: the animated theme contract's
 * ~1.5 megapixel bound, not the full device ratio. Drawn at 2560×1600 and more, every frame composited full-window layers
 * on the CPU wherever Chrome rasterises 2D canvases in software (Linux, a blocklisted GPU): Snow Pines drew 11 frames a
 * second there and 32 at this bound (`verification/bench/theme-frames`).
 */
export const sceneCanvas = (window: { readonly width: number; readonly height: number; readonly pixelRatio: number }) => {
  const size = { width: window.width, height: window.height }
  const [width, height] = sceneResolution(window)
  return { size, width, height, ratio: width / Math.max(1, size.width) }
}
const canvasOf = () => sceneCanvas({ ...viewport(), pixelRatio: globalThis.devicePixelRatio || 1 })

/**
 * A scene moving on a canvas a worker draws, ported from dshfiles `ui-styles/src/scene-stage.ts` (MIT): drawn as an
 * animated image, Chrome re-rasterises the whole viewport-sized SVG on the CPU every frame (Snow Pines kept 1.5 cores
 * busy). The SVG is compiled once here (`../vendor/dshfiles-stage/compile.ts`: each moving part a picture, each CSS
 * animation a track of sampled values); the worker then places those pictures on an `OffscreenCanvas` at most
 * `frameRate` times a second (the theme's budget), off the page's main thread, and only while `watchMotion` lets it.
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
  /** The most frames a second it draws: the theme's `animation.fps`, capped by the person's pick. */
  readonly frameRate: number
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
  const worker = new Worker(new URL('../vendor/dshfiles-stage/worker.ts', import.meta.url), { type: 'module', name: `notrecode-scene-${options.name}` })
  let live = true
  const post = (message: WorkerMessage, transfer: Transferable[] = []) => {
    if (live) worker.postMessage(message, transfer)
  }
  post({ type: 'canvas', canvas: offscreen }, [offscreen])
  worker.addEventListener('message', ({ data }: MessageEvent<{ readonly type: 'scale'; readonly scale: number }>) => {
    canvas.dataset['themeSceneScale'] = String(data.scale)
  })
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
    const { size, width, height, ratio } = canvasOf()
    const next = `${width}:${height}:${size.width}`
    if (next === frame) return
    frame = next
    post({ type: 'view', width, height, matrix: SceneView.view(plan.model.viewBox, size, { left: 0, top: 0 }, ratio) })
    const scale = SceneView.scale(plan.model.viewBox, size, ratio)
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
  const first = canvasOf()
  if (!(await raster(SceneView.scale(plan.model.viewBox, first.size, first.ratio)))) {
    stop()
    return undefined
  }
  options.onDrawn()
  globalThis.addEventListener('resize', place)
  stopWatching = watchMotion(moving => post({ type: 'run', running: moving, frameRate: options.frameRate }))
  return stop
}
