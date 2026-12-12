/// <reference lib="webworker" />
import { AdaptiveResolution } from '@notrecode/web-plugin/theme-scene-resolution'
import { Affine, type Matrix } from './matrix.ts'
import type { WorkerMessage } from './model.ts'
import { SceneRenderer } from './render.ts'

/**
 * The scene worker: owns the backdrop canvas (transferred from the page) and draws the compiled scene on it at the
 * display's frame rate, capped by `sceneFrameRate`. The page only tells it what to draw, the view, and whether to run,
 * so a busy page never makes the scene stutter and the scene never takes the page's main thread. notrecode adds
 * `AdaptiveResolution`: frames that stay over budget draw on a smaller canvas, which the page scales to fill.
 */
declare const self: DedicatedWorkerGlobalScope

let renderer: SceneRenderer | undefined
let canvas: OffscreenCanvas | undefined
let running = false
let interval = 1000 / 60
let last = Number.NEGATIVE_INFINITY
let handle: number | undefined
/** Scene time: it only advances while running, so a paused scene resumes where it stopped. */
let clock = 0
let since: number | undefined
const resolution = AdaptiveResolution.make()
/** The view the page asked for, before the adaptive scale. */
let view: { readonly width: number; readonly height: number; readonly matrix: Matrix } | undefined
let lastTick: number | undefined

const place = (): void => {
  if (view === undefined) return
  const scale = resolution.scale
  const width = Math.max(1, Math.round(view.width * scale))
  const height = Math.max(1, Math.round(view.height * scale))
  if (canvas !== undefined && (canvas.width !== width || canvas.height !== height)) {
    canvas.width = width
    canvas.height = height
  }
  renderer?.setView(width, height, Affine.multiply(Affine.scale(width / view.width, height / view.height), view.matrix))
}

const schedule = (): void => {
  if (handle !== undefined || !running || renderer === undefined) return
  handle = typeof self.requestAnimationFrame === 'function' ? self.requestAnimationFrame(frame) : self.setTimeout(() => frame(performance.now()), interval)
}

const cancel = (): void => {
  if (handle === undefined) return
  if (typeof self.cancelAnimationFrame === 'function') self.cancelAnimationFrame(handle)
  else self.clearTimeout(handle)
  handle = undefined
}

function frame(now: number): void {
  handle = undefined
  if (!running || renderer === undefined) return
  if (since !== undefined) clock += now - since
  since = now
  // Half a frame of slack, so a 60 fps cap on a 120 Hz display takes every other frame instead of beating.
  let workMs: number | undefined
  if (now - last >= interval - 4) {
    last = now
    const started = performance.now()
    if (renderer.draw(clock)) workMs = performance.now() - started
  }
  if (lastTick !== undefined && resolution.tick({ gapMs: now - lastTick, workMs, budgetMs: interval }) !== undefined) {
    place()
    renderer.draw(clock)
    self.postMessage({ type: 'scale', scale: resolution.scale })
  }
  lastTick = now
  if (!renderer.still) schedule()
}

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const message = event.data
  switch (message.type) {
    case 'canvas': {
      canvas = message.canvas
      const context = canvas.getContext('2d', { alpha: true })
      if (context === null) return
      renderer = new SceneRenderer(context, (width, height) => new OffscreenCanvas(width, height))
      return
    }
    case 'scene':
      renderer?.setScene(message.model, message.bitmaps)
      renderer?.draw(clock)
      schedule()
      return
    case 'view':
      view = { width: message.width, height: message.height, matrix: message.matrix }
      place()
      renderer?.draw(clock)
      return
    case 'run':
      running = message.running
      interval = 1000 / Math.max(1, message.frameRate)
      since = undefined
      lastTick = undefined
      if (running) schedule()
      else cancel()
      return
  }
}
