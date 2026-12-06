import { defineThemeDecoration } from '@maocode/web-plugin/theme-decoration'

/**
 * Claude Code's `theme-examples` scenes (vendored unchanged under `../vendor/theme-examples`, Apache-2.0, see its
 * NOTICE.md) behind the conversation, as dshfiles' ui-styles paints them: the scene as an image, so its own `<style>`
 * never reaches the page, under the glass tint each scene was drawn with (dshfiles `plugin-ui/src/theme/scene-catalog.ts`).
 * Each builder is a chunk of its own, loaded the first time its scene shows. The resting picture (the scene's
 * reduced-motion rules applied always, dshfiles `SceneCatalog.resting`) shows first; with motion on, `scene-motion.ts`
 * (a chunk of its own) compiles the scene and a worker draws it moving on a canvas over it, as dshfiles' scene stage does.
 */
const scenes = {
  'honu-lagoon': { glass: ['#e6fbff', 0.42], build: () => import('../vendor/theme-examples/honu-lagoon.ts').then(module => module.honuLagoonSvg()) },
  'koi-mosaic': { glass: ['#eef8f1', 0.36], build: () => import('../vendor/theme-examples/koi-mosaic.ts').then(module => module.koiMosaicSvg()) },
  'halftone-dawn': { glass: ['#f6ead9', 0.55], build: () => import('../vendor/theme-examples/halftone-dawn.ts').then(module => module.halftoneDawnSvg()) },
  'halftone-dusk': { glass: ['#1f2336', 0.5], build: () => import('../vendor/theme-examples/halftone-dawn.ts').then(module => module.halftoneDuskSvg()) },
  'plotter-tide': { glass: ['#f4efe4', 0.32], build: () => import('../vendor/theme-examples/plotter-tide.ts').then(module => module.plotterTideSvg()) },
  'plotter-tide-night': {
    glass: ['#141a27', 0.32],
    build: () => import('../vendor/theme-examples/plotter-tide.ts').then(module => module.plotterTideNightSvg()),
  },
  'dither-dunes': { glass: ['#f1e8d6', 0.34], build: () => import('../vendor/theme-examples/dither-dunes.ts').then(module => module.ditherDunesSvg()) },
  'dither-dunes-night': {
    glass: ['#1c1712', 0.4],
    build: () => import('../vendor/theme-examples/dither-dunes.ts').then(module => module.ditherDunesNightSvg()),
  },
  'paper-garden': { glass: ['#fbf6ec', 0.5], build: () => import('../vendor/theme-examples/paper-garden.ts').then(module => module.paperGardenSvg()) },
  'paper-garden-kraft': {
    glass: ['#35312a', 0.5],
    build: () => import('../vendor/theme-examples/paper-garden.ts').then(module => module.paperGardenKraftSvg()),
  },
  'night-reef': { glass: ['#0a1430', 0.4], build: () => import('../vendor/theme-examples/night-reef.ts').then(module => module.nightReefSvg()) },
  'snow-pines': { glass: ['#14143a', 0.5], build: () => import('../vendor/theme-examples/snow-pines.ts').then(module => module.snowPinesSvg()) },
  'braille-stars': { glass: ['#0a1430', 0.3], build: () => import('../vendor/theme-examples/braille-stars.ts').then(module => module.brailleStarsSvg()) },
  'teletext-clouds': {
    glass: ['#0d173f', 0.34],
    build: () => import('../vendor/theme-examples/teletext-clouds.ts').then(module => module.teletextCloudsSvg()),
  },
  'vector-range': { glass: ['#0e2f27', 0.42], build: () => import('../vendor/theme-examples/vector-range.ts').then(module => module.vectorRangeSvg()) },
  'departure-board': {
    glass: ['#1a120b', 0.34],
    build: () => import('../vendor/theme-examples/departure-board.ts').then(module => module.departureBoardSvg()),
  },
  blueprint: { glass: ['#0c2444', 0.42], build: () => import('../vendor/theme-examples/blueprint.ts').then(module => module.blueprintSvg()) },
  'deep-water': { glass: ['#062c3a', 0.34], build: () => import('../vendor/theme-examples/classic.ts').then(module => module.deepWaterSvg()) },
  aurora: { glass: ['#14123a', 0.3], build: () => import('../vendor/theme-examples/classic.ts').then(module => module.auroraSvg()) },
  ember: { glass: ['#2a0d12', 0.3], build: () => import('../vendor/theme-examples/classic.ts').then(module => module.emberSvg()) },
} as const satisfies Record<string, { readonly glass: readonly [string, number]; readonly build: () => Promise<string> }>

const isScene = (name: string): name is keyof typeof scenes => Object.hasOwn(scenes, name)

/** Every scene this module draws, and the SVG of one: what the catalog test checks without a page. */
export const sceneNames: ReadonlyArray<string> = Object.keys(scenes)
export const sceneSvg = (name: string): Promise<string | undefined> => (isScene(name) ? scenes[name].build() : Promise.resolve(undefined))

/** The scene with its reduced-motion rules applied always: its resting picture. */
const resting = (svg: string) => svg.replace(/@media\s*\(prefers-reduced-motion:\s*reduce\)/gu, '@media all')

const fill = (element: HTMLElement) => Object.assign(element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' })

export default defineThemeDecoration(({ host, name, moving, frameRate }) => {
  if (!isScene(name)) return () => undefined
  const scene = scenes[name]
  let live = true
  let stopMotion: (() => void) | undefined
  const picture = document.createElement('img')
  picture.alt = ''
  picture.decoding = 'async'
  picture.dataset['themeScene'] = name
  fill(picture)
  picture.style.objectFit = 'cover'
  const glass = document.createElement('div')
  fill(glass)
  glass.style.backgroundColor = scene.glass[0]
  glass.style.opacity = String(scene.glass[1])
  // A chunk gone after a rebuild (the scene's builder or its motion) leaves what is drawn so far: never a dead page.
  const missing = (part: string) => (error: unknown) =>
    console.warn(`The "${name}" theme shows ${part}: a part of it did not load (${String(error)}). Reload the page to see it whole.`)
  sceneSvg(name)
    .then(svg => {
      if (svg === undefined) return
      if (!live) return
      picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(resting(svg))}`
      host.append(picture, glass)
      if (!moving) return
      import('./scene-motion.ts')
        .then(motion =>
          motion.animateScene({
            host,
            before: glass,
            name,
            svg,
            frameRate,
            isLive: () => live,
            onDrawn: () => {
              picture.style.visibility = 'hidden'
            },
          }),
        )
        .then(stop => {
          if (live) stopMotion = stop
          else stop?.()
        })
        .catch(missing('its still picture'))
    })
    .catch(missing('its colours only'))
  return () => {
    live = false
    stopMotion?.()
    picture.remove()
    glass.remove()
  }
})
