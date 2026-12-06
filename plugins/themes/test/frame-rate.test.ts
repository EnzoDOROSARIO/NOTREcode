import { describe, expect, it } from '@effect/vitest'
import { themeCatalog } from '../src/index.ts'

/**
 * The frame budget each animated theme declares (`animation.fps`): Koi Pond's WebGL water at the display's 60, as DSH
 * draws it (owner round 37: it swam at 24 and looked like a slideshow next to DSH), a scene of placed sprites at 30
 * (each CSS step it samples is slow). The person's frame rate beside Motion can only lower it.
 */
describe('an animated theme frame budget', () => {
  it('is 60 for Koi Pond and 30 for every sprite scene', () => {
    const budgets = new Map(
      themeCatalog.flatMap(theme =>
        (['light', 'dark'] as const).flatMap(scheme => {
          const decoration = theme[scheme]?.decoration
          return decoration === undefined ? [] : [[`${decoration.module}#${decoration.name}`, decoration.animation?.fps]]
        }),
      ),
    )
    expect(budgets.get('@maocode/themes/theme/koi-pond#koi-pond')).toBe(60)
    expect([...budgets].filter(([key]) => key.startsWith('@maocode/themes/theme/scene#')).every(([, fps]) => fps === 30)).toBe(true)
  })
})
