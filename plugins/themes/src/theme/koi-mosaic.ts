import { defineAnimatedTheme } from '@notrecode/web-plugin/theme-scene'
import { KoiMosaic } from './koi-mosaic-scene.ts'

/**
 * The Koi Mosaic theme, an animated theme on Canvas 2D (`docs/guide/animated-themes.md`): the still picture is the scene's
 * first frame drawn on the page, so motion starts from it without a jump; moving, a worker (`koi-mosaic-worker.ts`) draws
 * it at the theme's 60 frames a second. No glass: the water is pale under the conversation by design, and the reading
 * surface is the page's (base.css).
 */
export default defineAnimatedTheme({
  still: ({ scheme }) => {
    const picture = document.createElement('canvas')
    picture.dataset['themeScene'] = 'koi-mosaic'
    Object.assign(picture.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })
    const ratio = Math.min(globalThis.devicePixelRatio || 1, Math.sqrt(1_500_000 / Math.max(1, globalThis.innerWidth * globalThis.innerHeight)))
    const width = Math.max(1, Math.round(globalThis.innerWidth * ratio))
    const height = Math.max(1, Math.round(globalThis.innerHeight * ratio))
    const frame = new OffscreenCanvas(width, height)
    const context = frame.getContext('2d')
    const shown = picture.getContext('bitmaprenderer')
    if (context !== null && shown !== null) {
      KoiMosaic.draw(context, scheme)({ width, height, time: 0 })
      shown.transferFromImageBitmap(frame.transferToImageBitmap())
    } else picture.style.background = scheme === 'dark' ? '#0b2a2d' : '#e4f6f1'
    return { picture }
  },
  // The dark half's decoration is `koi-mosaic-night`; the worker reads which from its name.
  scene: name =>
    Promise.resolve({
      worker: () => new Worker(new URL('./koi-mosaic-worker.ts', import.meta.url), { type: 'module', name: `notrecode-${name}` }),
    }),
})
