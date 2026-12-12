/// <reference lib="webworker" />
import { serveThemeScene } from '@notrecode/web-plugin/theme-scene-worker'
import { KoiMosaic } from './koi-mosaic-scene.ts'

declare const self: DedicatedWorkerGlobalScope

/** Koi Mosaic's worker: the page names it after the decoration it draws, `koi-mosaic` or `koi-mosaic-night` (`koi-mosaic.ts`). */
serveThemeScene({
  renderer: '2d',
  contextOptions: { alpha: false },
  start: context => KoiMosaic.draw(context, self.name.endsWith('-night') ? 'dark' : 'light'),
})
