import { describe, expect, it } from '@effect/vitest'
import { themeCatalog } from '../src/index.ts'
import { KoiMosaic } from '../src/theme/koi-mosaic-scene.ts'

/**
 * Koi Mosaic drawn live (owner round 40, img6): the compiled SVG drew about 5 frames a second on Linux and 10 on an M4,
 * its koi jumped a whole tile per step and looked broken, and it had no dark half. Now a Canvas 2D scene whose koi glide
 * on smooth loops, at 60 frames a second, in light and dark.
 */
const loops = KoiMosaic.loopsFor({ left: 0, width: 1600 })
const CELL = 20

describe('Koi Mosaic', () => {
  it('is an animated Canvas 2D theme at 60 frames a second, with a light and a dark half', () => {
    const koiMosaic = themeCatalog.find(theme => theme.id === 'koi-mosaic')
    expect(koiMosaic?.light?.decoration).toEqual({ module: '@notrecode/themes/theme/koi-mosaic', name: 'koi-mosaic', animation: { fps: 60, continuous: true } })
    expect(koiMosaic?.dark?.decoration).toEqual({
      module: '@notrecode/themes/theme/koi-mosaic',
      name: 'koi-mosaic-night',
      animation: { fps: 60, continuous: true },
    })
  })

  it('glides: a sixtieth of a second moves each koi’s head less than a tile, two seconds move it more than a tile', () => {
    for (let time = 0; time < 120; time += 7.3) {
      const now = KoiMosaic.koiAt({ time, loops })
      const frame = KoiMosaic.koiAt({ time: time + 1 / 60, loops })
      const second = KoiMosaic.koiAt({ time: time + 2, loops })
      now.forEach((spine, fish) => {
        const head = spine[0]
        const next = frame[fish]?.[0]
        const later = second[fish]?.[0]
        if (head === undefined || next === undefined || later === undefined) throw new Error('a koi has no head')
        const step = Math.hypot(next.x - head.x, next.y - head.y)
        expect(step).toBeGreaterThan(0)
        expect(step).toBeLessThan(CELL / 2)
        expect(Math.hypot(later.x - head.x, later.y - head.y)).toBeGreaterThan(CELL)
      })
    }
  })

  it('keeps a koi’s body in one piece: its spine points stay close together while it bends', () => {
    for (let time = 0; time < 120; time += 3.1)
      for (const spine of KoiMosaic.koiAt({ time, loops }))
        spine.forEach((point, index) => {
          const previous = spine[index - 1]
          if (previous === undefined) return
          expect(Math.hypot(point.x - previous.x, point.y - previous.y)).toBeLessThan(2 * CELL)
        })
  })

  it('swims a phone’s narrow pond too: the loops fit the visible width', () => {
    const phone = { left: 570, width: 462 }
    for (const loop of KoiMosaic.loopsFor(phone)) expect(loop.rx).toBeLessThan(phone.width / 2)
  })
})
