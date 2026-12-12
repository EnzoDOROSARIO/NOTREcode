/// <reference lib="webworker" />
import { serveThemeScene } from '@notrecode/web-plugin/theme-scene-worker'
import { drawTop, drawUnder } from '../koipond/draw.ts'
import { createFish3D } from '../koipond/fish3d.ts'
import { createProps3D } from '../koipond/props3d.ts'
import { Pond } from '../koipond/sim.ts'
import { createStage } from '../koipond/stage.ts'
import type { WaterLook } from '../koipond/water.ts'

// Upstream Natural look; slower rain keeps the water quiet behind text.
const NATURAL: WaterLook = {
  mode: 'color',
  palette: ['#000', '#000', '#000', '#000'],
  deep: '#062a33',
  shallow: '#175a56',
  tint: '#f2fbf8',
  pixel: 1,
  caustics: 0.45,
  waves: 0.8,
}
const STEP = 1 / 60

function painter(gl: WebGL2RenderingContext, canvas: OffscreenCanvas) {
  if (gl.getExtension('EXT_color_buffer_float') === null) return undefined
  const stage = createStage(canvas, gl)
  const under = new OffscreenCanvas(1, 1)
  const top = new OffscreenCanvas(1, 1)
  const uctx = under.getContext('2d')
  const tctx = top.getContext('2d')
  if (uctx === null || tctx === null) throw new Error('Offscreen 2D layers are unavailable')
  const fish = createFish3D(stage.renderer)
  const props = createProps3D(stage.renderer)
  let pond: Pond | undefined
  let accumulator = 0
  return ({ width, height, delta }: { readonly width: number; readonly height: number; readonly delta: number }) => {
    if (under.width !== width || under.height !== height || pond === undefined) {
      stage.setSize(width, height)
      under.width = top.width = width
      under.height = top.height = height
    }
    if (pond === undefined) {
      pond = new Pond({ width, height, fish: 9, fishSize: 0.22, pads: 4, petals: 10, minnows: 3, seed: 7 })
      pond.rain = 0.2
      pond.style = 'natural'
      for (let i = 0; i < 90; i++) pond.step(STEP)
    } else if (pond.w !== width || pond.h !== height) pond.resize(width, height)
    accumulator += delta
    while (accumulator >= STEP) {
      pond.step(STEP)
      accumulator -= STEP
    }
    drawUnder(uctx, pond, 0.8, false)
    drawTop(tctx, pond, true)
    fish.render(pond, width, height)
    props.render(pond, width, height, [])
    stage.render({ under, top, pond, look: NATURAL, dpr: 1, fish: fish.texture, props: props.texture })
  }
}

serveThemeScene({ renderer: 'webgl2', contextOptions: { preserveDrawingBuffer: true }, start: painter })
