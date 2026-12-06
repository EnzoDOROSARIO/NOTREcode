import { assert, describe, it } from '@effect/vitest'
import { FramePacer } from '../src/theme-scene-protocol.ts'

/**
 * How an animated theme's worker paces its frames (`serveThemeScene`): at most the theme's frame budget, in step with the
 * display, and on a clock that stops while the scene is paused, so a scene resumes where it stopped instead of jumping.
 */

/** Display ticks every `period` ms from `from`, `count` of them: what `requestAnimationFrame` hands the worker. */
const ticks = (from: number, period: number, count: number) => Array.from({ length: count }, (_, index) => from + index * period)

const drawnAt = (pacer: FramePacer, at: ReadonlyArray<number>, fps: number) => at.filter(now => pacer.tick(now, fps) !== undefined).length

describe('An animated theme frame pacer', () => {
  it('draws every display frame at a 60 fps budget on a 60 Hz display, and every other one on a 120 Hz display', () => {
    assert.strictEqual(drawnAt(FramePacer.make(), ticks(0, 1000 / 60, 60), 60), 60)
    assert.strictEqual(drawnAt(FramePacer.make(), ticks(0, 1000 / 120, 120), 60), 60)
  })

  it('draws at most the budget it is given: 30 a second on a 60 Hz display', () => {
    assert.strictEqual(drawnAt(FramePacer.make(), ticks(0, 1000 / 60, 60), 30), 30)
  })

  it('hands each drawn frame its scene time and the seconds since the last one, capped so a stall never teleports it', () => {
    const pacer = FramePacer.make()
    assert.deepStrictEqual(pacer.tick(1000, 60), { time: 0, delta: 0 })
    assert.deepStrictEqual(pacer.tick(1020, 60), { time: 0.02, delta: 0.02 })
    assert.deepStrictEqual(pacer.tick(3020, 60), { time: 2.02, delta: 0.1 })
  })

  it('stops its clock while paused, so a resumed scene goes on from where it stopped', () => {
    const pacer = FramePacer.make()
    pacer.tick(0, 60)
    pacer.tick(500, 60)
    pacer.pause()
    const resumed = pacer.tick(60_000, 60)
    assert.deepStrictEqual(resumed, { time: 0.5, delta: 0 })
    assert.deepStrictEqual(pacer.tick(60_016, 60), { time: 0.516, delta: 0.016 })
  })
})
