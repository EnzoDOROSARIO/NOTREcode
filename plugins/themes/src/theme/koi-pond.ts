import { defineThemeDecoration } from '@maocode/web-plugin/theme-decoration'

/**
 * The Koi Pond theme's picture: koipond's Natural look (`../vendor/koipond`, MIT, see its NOTICE.md), the koi under teal
 * water, one centred picture covering the area behind the conversation (tiled, its rounded corners showed at every
 * seam), under the scene's glass (dshfiles `scene-catalog.ts`: #176068 at 10 %). The image is an asset of its own,
 * fetched the first time the theme shows.
 */
const still = new URL('../vendor/koipond/look-natural.webp', import.meta.url).href

export default defineThemeDecoration(({ host }) => {
  const picture = document.createElement('div')
  picture.dataset['themeScene'] = 'koi-pond'
  Object.assign(picture.style, {
    position: 'absolute',
    inset: '0',
    backgroundImage: `url("${still}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  })
  const glass = document.createElement('div')
  Object.assign(glass.style, { position: 'absolute', inset: '0', backgroundColor: '#176068', opacity: '0.1' })
  host.append(picture, glass)
  return () => {
    picture.remove()
    glass.remove()
  }
})
