import { describe, expect, it } from '@effect/vitest'
import { themeCatalog } from '../src/index.ts'

/**
 * The frame budget each animated theme declares (`animation.fps`): the display's 60 for every one, as DSH draws Koi Pond
 * (owner round 37: it swam at 24 and looked like a slideshow next to DSH; round 40: every animated theme at 60). A scene
 * whose CSS steps draws only when a step changes, so its budget costs nothing between steps. The person's frame rate
 * beside Motion can only lower it.
 */
describe('an animated theme frame budget', () => {
  it('is 60 for Koi Pond, Koi Mosaic, Glyph Reef and every sprite scene', () => {
    const budgets = new Map(
      themeCatalog.flatMap(theme =>
        (['light', 'dark'] as const).flatMap(scheme => {
          const decoration = theme[scheme]?.decoration
          return decoration === undefined ? [] : [[`${decoration.module}#${decoration.name}`, decoration.animation?.fps]]
        }),
      ),
    )
    expect(budgets.size).toBeGreaterThan(20)
    expect([...budgets].filter(([, fps]) => fps !== 60)).toEqual([])
  })
})
