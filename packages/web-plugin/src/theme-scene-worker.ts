/// <reference lib="webworker" />
import { FramePacer, type ThemeSceneMessage, type ThemeSceneStatus, type ThemeSceneTime } from './theme-scene-protocol.ts'
import { AdaptiveResolution } from './theme-scene-resolution.ts'

/**
 * The worker half of an animated theme (`docs/guide/animated-themes.md`): a theme's worker module calls
 * `serveThemeScene` once with the context it draws on and how to start drawing; this owns the rest, ported from
 * dshfiles' scene and pond workers (MIT): the canvas the page transfers, its size, frames paced to the display and the
 * theme's budget (`FramePacer`), a clock that stops while the page pauses the scene, and `unavailable` to the page
 * (which keeps the still picture) when there is no context, WebGL runs in software, the context is lost or a frame throws.
 * The canvas follows `AdaptiveResolution`: frames that stay over budget draw on fewer pixels, the page scales them to fill.
 */
declare const self: DedicatedWorkerGlobalScope

/** One frame to draw: the canvas's pixel size, seconds of scene time and seconds since the last frame drawn. */
interface ThemeSceneFrame extends ThemeSceneTime {
  readonly width: number
  readonly height: number
}

type Draw = (frame: ThemeSceneFrame) => void

/**
 * What a theme's worker draws with: `2d` for a canvas scene, `webgl2` for a GPU one (refused on a software renderer), extra
 * context attributes, and `start`, called once with the context, answering how to draw a frame or undefined when the
 * scene cannot run here.
 */
type ThemeSceneSetup =
  | {
      readonly renderer: '2d'
      readonly contextOptions?: CanvasRenderingContext2DSettings
      readonly start: (context: OffscreenCanvasRenderingContext2D, canvas: OffscreenCanvas) => Draw | undefined
    }
  | {
      readonly renderer: 'webgl2'
      readonly contextOptions?: WebGLContextAttributes
      readonly start: (context: WebGL2RenderingContext, canvas: OffscreenCanvas) => Draw | undefined
    }

/** Software WebGL can expose the same features as hardware but is too expensive for an ambient backdrop (dshfiles `graphics.ts`). */
const softwareRenderer = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render/iu

const onHardware = (gl: WebGL2RenderingContext) => {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  return !softwareRenderer.test(String(gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL)))
}

const begin = (scene: ThemeSceneSetup, canvas: OffscreenCanvas): Draw | undefined => {
  if (scene.renderer === 'webgl2') {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, failIfMajorPerformanceCaveat: true, ...scene.contextOptions })
    return gl !== null && onHardware(gl) ? scene.start(gl, canvas) : undefined
  }
  const context = canvas.getContext('2d', { alpha: true, ...scene.contextOptions })
  return context === null ? undefined : scene.start(context, canvas)
}

export const serveThemeScene = (scene: ThemeSceneSetup): void => {
  const pacer = FramePacer.make()
  const resolution = AdaptiveResolution.make()
  let canvas: OffscreenCanvas | undefined
  let base = { width: 0, height: 0 }
  let lastTick: number | undefined
  let draw: Draw | undefined
  let fps = 0
  let handle: number | undefined
  let ready = false
  let failed = false
  const status = (value: ThemeSceneStatus) => self.postMessage(value)
  const cancel = () => {
    if (handle === undefined) return
    if (typeof self.cancelAnimationFrame === 'function') self.cancelAnimationFrame(handle)
    else self.clearTimeout(handle)
    handle = undefined
  }
  const unavailable = (reason: string | undefined) => {
    if (failed) return
    failed = true
    cancel()
    draw = undefined
    if (reason !== undefined) console.warn(`An animated theme stopped drawing (${reason}); the page shows its still picture.`)
    // The page removes the canvas and ends this worker, which releases the context and everything drawn on it.
    status('unavailable')
  }
  const resize = () => {
    if (canvas === undefined) return
    const width = Math.max(1, Math.round(base.width * resolution.scale))
    const height = Math.max(1, Math.round(base.height * resolution.scale))
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width
    canvas.height = height
  }
  const schedule = () => {
    if (handle !== undefined || fps === 0 || draw === undefined || canvas === undefined || canvas.width === 0) return
    handle = typeof self.requestAnimationFrame === 'function' ? self.requestAnimationFrame(frame) : self.setTimeout(() => frame(performance.now()), 1000 / fps)
  }
  function frame(now: number): void {
    handle = undefined
    if (fps === 0 || draw === undefined || canvas === undefined) return
    const time = pacer.tick(now, fps)
    let workMs: number | undefined
    if (time !== undefined) {
      const started = performance.now()
      try {
        draw({ width: canvas.width, height: canvas.height, ...time })
      } catch (error) {
        unavailable(String(error))
        return
      }
      workMs = performance.now() - started
      if (!ready) {
        ready = true
        status('ready')
      }
    }
    if (lastTick !== undefined && resolution.tick({ gapMs: now - lastTick, workMs, budgetMs: 1000 / fps }) !== undefined) {
      resize()
      status({ type: 'scale', scale: resolution.scale })
    }
    lastTick = now
    schedule()
  }
  self.onmessage = ({ data }: MessageEvent<ThemeSceneMessage>) => {
    if (failed) return
    switch (data.type) {
      case 'canvas': {
        canvas = data.canvas
        canvas.addEventListener('webglcontextlost', () => unavailable('the WebGL context was lost'))
        try {
          draw = begin(scene, canvas)
        } catch (error) {
          unavailable(String(error))
          return
        }
        if (draw === undefined) unavailable(undefined)
        break
      }
      case 'size':
        base = { width: data.width, height: data.height }
        resize()
        break
      case 'rate':
        fps = data.fps
        lastTick = undefined
        if (fps === 0) {
          cancel()
          pacer.pause()
        }
        break
    }
    schedule()
  }
}
