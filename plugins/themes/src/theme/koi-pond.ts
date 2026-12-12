import { defineAnimatedTheme } from '@notrecode/web-plugin/theme-scene'
import { glassLayer } from './glass.ts'

/**
 * The Koi Pond theme: koipond's Natural look (`../vendor/koipond`, MIT, see its NOTICE.md), the koi under teal water,
 * under the scene's glass (dshfiles `scene-catalog.ts`: #176068 at 10 %). The still picture is koipond's preview image,
 * fetched the first time the theme shows. Moving, koipond's WebGL2 water, fish, pads and petals are drawn with three.js
 * by a worker (`../vendor/dshfiles-stage/pond-worker.ts`, a chunk of its own) at the theme's 60 frames a second.
 */
const still = new URL('../vendor/koipond/look-natural.webp', import.meta.url).href

/**
 * A backdrop is not a full-resolution game: the pond's canvas and render targets stay under ~0.9 megapixels, also on
 * HiDPI, and the page scales the canvas up (dshfiles `pond-protocol.ts` `pondResolution`, MIT).
 */
const pondResolution = (viewport: { readonly width: number; readonly height: number }) => {
  const scale = Math.min(1, 1440 / Math.max(viewport.width, viewport.height), Math.sqrt(900_000 / (viewport.width * viewport.height)))
  return [Math.max(1, Math.floor(viewport.width * scale)), Math.max(1, Math.floor(viewport.height * scale))] as const
}

export default defineAnimatedTheme({
  still: () => {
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
    return { picture, glass: glassLayer('#176068', 0.1) }
  },
  scene: () =>
    Promise.resolve({
      worker: () => new Worker(new URL('../vendor/dshfiles-stage/pond-worker.ts', import.meta.url), { type: 'module', name: 'notrecode-koi-pond' }),
      resolution: pondResolution,
    }),
})
