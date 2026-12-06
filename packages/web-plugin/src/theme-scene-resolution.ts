/**
 * A backdrop's canvas need not be sharper than ~1.5 megapixels: it sits behind glass and text, and a canvas the GPU does
 * not draw (Chrome on Linux often rasterises 2D canvases in software while WebGL runs on the GPU) costs per pixel. The
 * canvas's pixels for a window in CSS pixels and its device ratio; the page scales the canvas up to fill.
 */
export const sceneResolution = (viewport: { readonly width: number; readonly height: number; readonly pixelRatio: number }) => {
  const scale = Math.min(viewport.pixelRatio, Math.sqrt(1_500_000 / Math.max(1, viewport.width * viewport.height)))
  return [Math.max(1, Math.round(viewport.width * scale)), Math.max(1, Math.round(viewport.height * scale))] as const
}

/** The canvas scales an animated theme steps through, full first: below a third of its pixels a backdrop turns to mush. */
const steps = [1, 0.75, 0.5, 0.35] as const
/** Ticks one overload verdict reads: half a second at 60 Hz, so one slow frame (a GC, a tab switch) is not a trend. */
const downWindow = 30
/** Ticks of headroom before stepping back up, four seconds at 60 Hz; doubled each time an up step had to be undone. */
const baseUpWindow = 240
const maxUpWindow = baseUpWindow * 16
/** Late: ticks arrive a quarter later than the budget allows, or a draw alone takes the whole frame. */
const lateGap = 1.25
/** Headroom: draws take under 40% of the frame. One step up multiplies the pixels by 1.8–2.3, still under budget. */
const headroom = 0.4

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/**
 * The canvas scale an animated theme's worker draws at, adapted to what its frames cost, as video players and games pick
 * a render scale (YouTube's auto quality, dynamic resolution in console games): while the frames stay over the budget it
 * steps the canvas down, and steps back up once they leave headroom. Each display tick reports the gap since the last
 * tick and, when it drew, how long the draw took; `tick` answers the new scale when it changes. A tick that drew nothing
 * (a stepped scene between steps) counts only for its gap.
 */
const make = () => {
  let step = 0
  let gaps: Array<number> = []
  let works: Array<number> = []
  let upWindow = baseUpWindow
  /** Ticks since the last up step, while it is still on trial; undefined once it held a whole window. */
  let sinceUp: number | undefined
  const reset = () => {
    gaps = []
    works = []
  }
  return {
    get scale(): number {
      return steps[step] ?? 1
    },
    tick: (input: { readonly gapMs: number; readonly workMs: number | undefined; readonly budgetMs: number }): number | undefined => {
      gaps.push(input.gapMs)
      if (input.workMs !== undefined) works.push(input.workMs)
      if (sinceUp !== undefined && ++sinceUp >= upWindow) {
        sinceUp = undefined
        upWindow = baseUpWindow
      }
      if (gaps.length >= downWindow && step < steps.length - 1) {
        const recentWorks = works.slice(-downWindow)
        const late = median(gaps.slice(-downWindow)) > input.budgetMs * lateGap
        const slow = recentWorks.length >= downWindow / 3 && median(recentWorks) > input.budgetMs
        if (late || slow) {
          step++
          if (sinceUp !== undefined) upWindow = Math.min(maxUpWindow, upWindow * 2)
          sinceUp = undefined
          reset()
          return steps[step]
        }
      }
      if (gaps.length < upWindow) return undefined
      const roomy = step > 0 && works.length >= downWindow && median(works) < input.budgetMs * headroom && median(gaps) <= input.budgetMs * lateGap
      reset()
      if (!roomy) return undefined
      step--
      sinceUp = 0
      return steps[step]
    },
  }
}

export const AdaptiveResolution = { make }
