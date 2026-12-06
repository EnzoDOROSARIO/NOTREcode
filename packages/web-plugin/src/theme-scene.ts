import { defineThemeDecoration, type ThemeDecoration, type ThemeDecorationOptions } from './theme-decoration.ts'
import type { ThemeSceneMessage, ThemeSceneStatus } from './theme-scene-protocol.ts'

/**
 * The page half of an animated theme (`docs/guide/animated-themes.md`), ported from dshfiles' scene and pond stages
 * (MIT): a still picture drawn at once, and, when the theme may move, a worker that draws the scene on a canvas over it at
 * most the theme's frame budget, paused while the tab is hidden or unfocused or the system asks for reduced motion. A
 * browser that cannot (no `OffscreenCanvas`, no worker, no hardware WebGL2, a lost context, a chunk gone after a
 * rebuild) keeps the still picture. Purely decorative: no pointer, scroll or keyboard listeners.
 */

/** The moving half: how to start the worker that draws (`theme-scene-worker.ts`) and the canvas's pixel size. */
interface ThemeScene {
  /** `() => new Worker(new URL('./my-scene-worker.ts', import.meta.url), { type: 'module' })`, so the bundler finds it. */
  readonly worker: () => Worker
  /** The canvas's pixels for the window in CSS pixels and its device ratio; the page scales the canvas to fill. */
  readonly resolution?: (viewport: { readonly width: number; readonly height: number; readonly pixelRatio: number }) => readonly [number, number]
}

/** The still half: the picture and an optional glass over the scene, appended to the decoration's element in order. */
interface ThemeStill {
  readonly picture: HTMLElement
  readonly glass?: HTMLElement
  readonly stop?: () => void
}

/** A backdrop's canvas need not be sharper than ~1.5 megapixels: it sits behind glass and text. */
const defaultResolution = (viewport: { readonly width: number; readonly height: number; readonly pixelRatio: number }) => {
  const scale = Math.min(viewport.pixelRatio, Math.sqrt(1_500_000 / Math.max(1, viewport.width * viewport.height)))
  return [Math.max(1, Math.round(viewport.width * scale)), Math.max(1, Math.round(viewport.height * scale))] as const
}

/**
 * When a moving decoration may draw, as dshfiles' `SceneView.moving` decides it: the tab shown and focused, and no
 * reduced-motion request. Follows what changes while the decoration is up; answers how to stop following.
 */
export const watchMotion = (onChange: (moving: boolean) => void): (() => void) => {
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  let last: boolean | undefined
  const check = () => {
    const moving = !document.hidden && document.hasFocus() && reduced?.matches !== true
    if (moving === last) return
    last = moving
    onChange(moving)
  }
  document.addEventListener('visibilitychange', check)
  globalThis.addEventListener('focus', check)
  globalThis.addEventListener('blur', check)
  reduced?.addEventListener('change', check)
  check()
  return () => {
    document.removeEventListener('visibilitychange', check)
    globalThis.removeEventListener('focus', check)
    globalThis.removeEventListener('blur', check)
    reduced?.removeEventListener('change', check)
  }
}

/** Starts `scene` on a canvas inserted before `before` in `host`; answers how to stop, or undefined where it cannot run. */
const playThemeScene = (options: {
  readonly host: HTMLElement
  readonly before: Element | null
  readonly scene: ThemeScene
  readonly frameRate: number
  readonly name: string
  readonly onDrawing: (drawing: boolean) => void
}): (() => void) | undefined => {
  const canvas = document.createElement('canvas')
  if (typeof canvas.transferControlToOffscreen !== 'function' || typeof Worker !== 'function') return undefined
  canvas.dataset['themeSceneCanvas'] = options.name
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'none' })
  const offscreen = canvas.transferControlToOffscreen()
  const worker = options.scene.worker()
  const resolution = options.scene.resolution ?? defaultResolution
  let live = true
  const post = (message: ThemeSceneMessage, transfer: Transferable[] = []) => {
    if (live) worker.postMessage(message, transfer)
  }
  let size = ''
  const place = () => {
    const [width, height] = resolution({ width: globalThis.innerWidth, height: globalThis.innerHeight, pixelRatio: globalThis.devicePixelRatio || 1 })
    const next = `${width}:${height}`
    if (next === size) return
    size = next
    post({ type: 'size', width, height })
  }
  let stopWatching: (() => void) | undefined
  const stop = () => {
    if (!live) return
    live = false
    stopWatching?.()
    globalThis.removeEventListener('resize', place)
    worker.terminate()
    canvas.remove()
    options.onDrawing(false)
  }
  worker.addEventListener('message', ({ data }: MessageEvent<ThemeSceneStatus>) => {
    if (data === 'unavailable') return stop()
    canvas.style.display = 'block'
    options.onDrawing(true)
  })
  worker.addEventListener('error', event => {
    event.preventDefault()
    console.warn(`The "${options.name}" theme shows its still picture: its scene's worker failed (${event.message}).`)
    stop()
  })
  options.host.insertBefore(canvas, options.before)
  post({ type: 'canvas', canvas: offscreen }, [offscreen])
  place()
  globalThis.addEventListener('resize', place)
  stopWatching = watchMotion(moving => post({ type: 'rate', fps: moving ? options.frameRate : 0 }))
  return stop
}

/**
 * A theme decoration that animates: `still` draws at once and stays the whole decoration whenever the theme may not move;
 * `scene` loads (a chunk of its own) only when it may, and its worker draws over the still picture, which stops painting
 * while the canvas draws. The page hands the frame budget (the theme's `animation.fps`, capped by the person's pick).
 */
export const defineAnimatedTheme = (theme: {
  readonly still: (options: ThemeDecorationOptions) => ThemeStill
  readonly scene: (name: string) => Promise<ThemeScene>
}): ThemeDecoration =>
  defineThemeDecoration(options => {
    const still = theme.still(options)
    options.host.append(still.picture, ...(still.glass === undefined ? [] : [still.glass]))
    let live = true
    let stopScene: (() => void) | undefined
    if (options.moving && options.frameRate > 0)
      theme
        .scene(options.name)
        .then(scene => {
          if (!live) return
          stopScene = playThemeScene({
            host: options.host,
            before: still.glass ?? null,
            scene,
            frameRate: options.frameRate,
            name: options.name,
            onDrawing: drawing => {
              still.picture.style.visibility = drawing ? 'hidden' : 'visible'
            },
          })
        })
        .catch((error: unknown) =>
          console.warn(`The "${options.name}" theme shows its still picture: its moving scene did not load (${String(error)}). Reload the page for motion.`),
        )
    return () => {
      live = false
      stopScene?.()
      still.stop?.()
      still.picture.remove()
      still.glass?.remove()
    }
  })
