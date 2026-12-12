import { describe, expect, it } from '@effect/vitest'
import { themeCatalog } from '../src/index.ts'
import { reefAt } from '../src/theme/glyph-reef-scene.ts'

/**
 * Glyph Reef, the Canvas 2D example of the animated theme contract: Night Reef's turtle and ray on their laps (a long
 * leg, a short turn, the long leg back, a short turn), drawn live by a worker at 60 frames a second.
 */
describe('Glyph Reef', () => {
  it('is offered after Night Reef, in its colours, animated at 60 frames a second', () => {
    const ids = themeCatalog.map(theme => theme.id)
    expect(ids.indexOf('glyph-reef')).toBe(ids.indexOf('night-reef') + 1)
    const glyphReef = themeCatalog.find(theme => theme.id === 'glyph-reef')
    expect(glyphReef?.dark?.colors).toEqual(themeCatalog.find(theme => theme.id === 'night-reef')?.dark?.colors)
    expect(glyphReef?.dark?.decoration).toEqual({ module: '@notrecode/themes/theme/glyph-reef', name: 'glyph-reef', animation: { fps: 60, continuous: true } })
    expect(glyphReef?.light).toBeUndefined()
  })

  it('moves both animals every frame: a sixtieth of a second later neither is where it was', () => {
    const now = reefAt(10)
    const next = reefAt(10 + 1 / 60)
    expect(next.turtle.y).not.toBe(now.turtle.y)
    expect(next.ray.y).not.toBe(now.ray.y)
  })

  it('swims each lap leg by leg, the turtle down the gutter and back up, the ray up and back down', () => {
    const legs = (animal: 'turtle' | 'ray') => {
      const seen: string[] = []
      for (let time = 0; time < 160; time += 0.5) {
        const heading = reefAt(time)[animal].heading
        if (seen.at(-1) !== heading) seen.push(heading)
      }
      return seen
    }
    expect(legs('turtle').join(' ')).toContain('down left up right')
    expect(legs('ray').join(' ')).toContain('up right down left')
  })

  it('keeps the laps inside Night Reef’s bands: the turtle between 290 and 570, the ray between 420 and 700', () => {
    for (let time = 0; time < 80; time += 0.25) {
      const reef = reefAt(time)
      expect(reef.turtle.y).toBeGreaterThanOrEqual(290)
      expect(reef.turtle.y).toBeLessThanOrEqual(570)
      expect(reef.ray.y).toBeGreaterThanOrEqual(420)
      expect(reef.ray.y).toBeLessThanOrEqual(700)
    }
  })
})
