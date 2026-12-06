import { assert, describe, it } from '@effect/vitest'
import { themeCatalog } from '@maocode/themes'
import { ThemeCards } from '../src/web/views/theme-cards.ts'

/**
 * Owner round 37: Koi Mosaic and Koi Pond read the same as swatches. A card now names the theme's own scene per scheme,
 * so the picker draws the theme's still picture in it, and marks the themes that move.
 */
describe('theme cards', () => {
  const cards = ThemeCards.of(themeCatalog)
  const card = (id: string) => cards.find(each => each.id === id)

  it('a pictured theme names its scene per scheme, so the card draws the theme’s own still picture', () => {
    assert.deepStrictEqual(card('koi-mosaic')?.scenes, {
      light: { module: '@maocode/themes/theme/koi-mosaic', name: 'koi-mosaic' },
      dark: { module: '@maocode/themes/theme/koi-mosaic', name: 'koi-mosaic-night' },
    })
    assert.deepStrictEqual(card('koi-pond')?.scenes.dark, { module: '@maocode/themes/theme/koi-pond', name: 'koi-pond' })
    assert.notDeepEqual(card('koi-mosaic')?.scenes, card('koi-pond')?.scenes, 'the two koi themes draw two different pictures')
  })

  it('marks the themes that move, and only those', () => {
    assert.isTrue(card('koi-pond')?.animated)
    assert.isFalse(card('neutral')?.animated)
    assert.deepStrictEqual(card('neutral')?.scenes, { light: null, dark: null })
    assert.isFalse(card('default')?.animated, 'a built-in theme draws no picture')
  })
})
