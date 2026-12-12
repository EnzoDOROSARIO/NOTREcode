import { defineAnimatedTheme } from '@notrecode/web-plugin/theme-scene'
import { glassLayer } from './glass.ts'
import { glyphReef } from './glyph-reef-scene.ts'

/**
 * The Glyph Reef theme, an animated theme on Canvas 2D (`docs/guide/animated-themes.md`): the still picture is the scene's
 * first frame drawn on the page at the window's size, so motion starts from it without a jump; moving, a worker (`glyph-reef-worker.ts`) draws it at the theme's
 * 60 frames a second, under Night Reef's glass (#0a1430 at 40 %).
 */
export default defineAnimatedTheme({
  still: () => {
    const picture = document.createElement('canvas')
    picture.dataset['themeScene'] = 'glyph-reef'
    Object.assign(picture.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2)
    const width = Math.max(1, Math.round(globalThis.innerWidth * ratio))
    const height = Math.max(1, Math.round(globalThis.innerHeight * ratio))
    const frame = new OffscreenCanvas(width, height)
    const context = frame.getContext('2d')
    const shown = picture.getContext('bitmaprenderer')
    if (context !== null && shown !== null) {
      glyphReef(context)({ width, height, time: 0 })
      shown.transferFromImageBitmap(frame.transferToImageBitmap())
    } else picture.style.background = '#0a1430'
    return { picture, glass: glassLayer('#0a1430', 0.4) }
  },
  scene: () =>
    Promise.resolve({
      worker: () => new Worker(new URL('./glyph-reef-worker.ts', import.meta.url), { type: 'module', name: 'notrecode-glyph-reef' }),
    }),
})
