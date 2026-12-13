import { describe, expect, it } from '@effect/vitest'
import { sceneCanvas } from '../src/theme/scene-motion.ts'
import { SceneView } from '../src/vendor/dshfiles-stage/view.ts'

/**
 * The gallery scenes' moving canvas (owner round 40): drawn at the full device ratio, a 1280×800 window at 2× was a
 * 2560×1600 canvas whose layers the worker composited every frame, on the CPU wherever Chrome rasterises 2D canvases in
 * software (Snow Pines 11 frames a second, Dither Dunes 7, `verification/bench/theme-frames`). And a phone showed the middle of a
 * 1600-wide board, where the scenes draw nothing: their art lives in the right gutter.
 */
describe('a gallery scene on its canvas', () => {
  it('stays under ~1.5 megapixels on a HiDPI desktop and a phone, scaled up to fill the window', () => {
    for (const window of [
      { width: 1280, height: 800, pixelRatio: 2 },
      { width: 2560, height: 1440, pixelRatio: 1 },
      { width: 390, height: 844, pixelRatio: 3 },
    ]) {
      const canvas = sceneCanvas(window)
      expect(canvas.width * canvas.height).toBeLessThanOrEqual(1_510_000)
      expect(canvas.ratio).toBeLessThanOrEqual(window.pixelRatio)
      expect(canvas.width / canvas.height).toBeCloseTo(window.width / window.height, 2)
    }
    expect(sceneCanvas({ width: 800, height: 600, pixelRatio: 1 }).ratio).toBe(1)
  })

  it('keeps the board’s right edge, where the art is, on a narrow window', () => {
    const board = [0, 0, 1600, 1000] as const
    const phone = { width: 390, height: 844 }
    const [scale, , , , x] = SceneView.view(board, phone, { left: 0, top: 0 }, 1)
    expect(x + 1600 * scale).toBeCloseTo(phone.width, 5)
    // A window as wide as the board crops nothing across it.
    const [, , , , wide] = SceneView.view(board, { width: 1280, height: 800 }, { left: 0, top: 0 }, 1)
    expect(wide).toBeCloseTo(0, 5)
  })
})
