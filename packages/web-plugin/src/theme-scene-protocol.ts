/**
 * What the page and an animated theme's worker say to each other (`theme-scene.ts` on the page,
 * `theme-scene-worker.ts` in the worker): the canvas once, its pixel size whenever the window changes, and the frame
 * budget, 0 while the scene must hold still (a hidden or unfocused tab, a reduced-motion request).
 */
export type ThemeSceneMessage =
  | { readonly type: 'canvas'; readonly canvas: OffscreenCanvas }
  | { readonly type: 'size'; readonly width: number; readonly height: number }
  | { readonly type: 'rate'; readonly fps: number }

/**
 * `ready` after the first frame drawn; `unavailable` when it cannot draw (no context, software WebGL, a throw); `scale` when
 * the canvas stepped to another share of the window's pixels (`AdaptiveResolution`).
 */
export type ThemeSceneStatus = 'ready' | 'unavailable' | { readonly type: 'scale'; readonly scale: number }

/** A frame as the scene sees it: seconds of scene time, and seconds since the frame it drew last. */
export interface ThemeSceneTime {
  readonly time: number
  readonly delta: number
}

/** Slack under the frame interval, so a 60 fps budget on a 120 Hz display takes every other frame instead of beating. */
const slackMs = 4
/** The most scene time one frame may cover: a stalled tab resumes moving, it never jumps ahead. */
const maxDeltaMs = 100

/**
 * The worker's pacing, as dshfiles' scene worker paces it: a display tick draws when the budget allows, and the scene's
 * clock advances only while ticks arrive, so a paused scene resumes where it stopped.
 */
const make = () => {
  let clock = 0
  let since: number | undefined
  let lastWall: number | undefined
  let lastClock = 0
  return {
    tick: (now: number, fps: number): ThemeSceneTime | undefined => {
      if (since !== undefined) clock += now - since
      since = now
      if (lastWall !== undefined && now - lastWall < 1000 / Math.max(1, fps) - slackMs) return undefined
      const delta = lastWall === undefined ? 0 : Math.min(maxDeltaMs, clock - lastClock)
      lastWall = now
      lastClock = clock
      return { time: clock / 1000, delta: delta / 1000 }
    },
    pause: () => {
      since = undefined
    },
  }
}

export type FramePacer = ReturnType<typeof make>

export const FramePacer = { make }
