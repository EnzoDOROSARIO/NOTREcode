import { describe, expect, it } from '@effect/vitest'
import { AdaptiveResolution } from '../src/theme-scene-resolution.ts'

/**
 * Lead decision 2026-12-06: an animated theme whose frames stay over budget steps its canvas down, and back up when the
 * frames leave headroom, in the shared helper so every theme's worker gets it.
 */
const budgetMs = 1000 / 60

const run = (resolution: ReturnType<typeof AdaptiveResolution.make>, ticks: number, tick: { gapMs: number; workMs: number | undefined }) => {
  const changes: Array<number> = []
  for (let index = 0; index < ticks; index++) {
    const changed = resolution.tick({ ...tick, budgetMs })
    if (changed !== undefined) changes.push(changed)
  }
  return changes
}

describe('AdaptiveResolution', () => {
  it('starts at full scale and holds it while frames keep the budget', () => {
    const resolution = AdaptiveResolution.make()
    expect(resolution.scale).toBe(1)
    expect(run(resolution, 2000, { gapMs: budgetMs, workMs: 6 })).toEqual([])
  })

  it('steps down while frames stay late, one step per window, to its floor', () => {
    const resolution = AdaptiveResolution.make()
    expect(run(resolution, 30, { gapMs: 40, workMs: 30 })).toEqual([0.75])
    expect(run(resolution, 1000, { gapMs: 40, workMs: 30 })).toEqual([0.5, 0.35])
    expect(resolution.scale).toBe(0.35)
  })

  it('a single slow frame is not a trend', () => {
    const resolution = AdaptiveResolution.make()
    const changes = [
      ...run(resolution, 10, { gapMs: budgetMs, workMs: 4 }),
      ...run(resolution, 1, { gapMs: 200, workMs: 150 }),
      ...run(resolution, 50, { gapMs: budgetMs, workMs: 4 }),
    ]
    expect(changes).toEqual([])
  })

  it('a slow draw counts even when ticks keep time (a timer-paced worker)', () => {
    const resolution = AdaptiveResolution.make()
    expect(run(resolution, 30, { gapMs: budgetMs, workMs: 25 })).toEqual([0.75])
  })

  it('a tick that drew nothing (a stepped scene between steps) never reads as headroom or overload by itself', () => {
    const resolution = AdaptiveResolution.make()
    run(resolution, 30, { gapMs: 40, workMs: 30 })
    expect(run(resolution, 2000, { gapMs: budgetMs, workMs: undefined })).toEqual([])
  })

  it('steps back up once frames leave headroom, and waits longer after an up step proved wrong', () => {
    const resolution = AdaptiveResolution.make()
    run(resolution, 30, { gapMs: 40, workMs: 30 })
    expect(resolution.scale).toBe(0.75)
    expect(run(resolution, 240, { gapMs: budgetMs, workMs: 3 })).toEqual([1])
    expect(run(resolution, 30, { gapMs: 40, workMs: 30 })).toEqual([0.75])
    expect(run(resolution, 240, { gapMs: budgetMs, workMs: 3 })).toEqual([])
    expect(run(resolution, 240, { gapMs: budgetMs, workMs: 3 })).toEqual([1])
  })
})
