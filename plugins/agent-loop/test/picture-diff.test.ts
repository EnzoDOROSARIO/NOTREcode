import { describe, expect, it } from '@effect/vitest'
import { pictureDiff, type Raster } from '../src/picture-diff.ts'

/** A grey picture with boxes painted black: `[left, top, width, height]` in pixels. */
const picture = (width: number, height: number, ...boxes: ReadonlyArray<readonly [number, number, number, number]>): Raster => {
  const data = new Uint8ClampedArray(width * height * 4).fill(200)
  for (const [left, top, wide, high] of boxes)
    for (let y = top; y < top + high; y += 1) for (let x = left; x < left + wide; x += 1) data.set([0, 0, 0], (y * width + x) * 4)

  return { width, height, data }
}

describe('what differs between two pictures', () => {
  it('boxes each changed area, in fractions of the picture', () => {
    const found = pictureDiff(picture(320, 160), picture(320, 160, [32, 32, 16, 16], [240, 128, 32, 16]))
    expect(found).toEqual({
      kind: 'areas',
      areas: [
        { x: 0.1, y: 0.2, width: expect.closeTo(0.05), height: expect.closeTo(0.1) },
        { x: 0.75, y: 0.8, width: expect.closeTo(0.1), height: expect.closeTo(0.1) },
      ],
    })
  })

  it('draws one box around changes a line apart, also when only the larger box reaches the next', () => {
    const found = pictureDiff(picture(640, 320), picture(640, 320, [0, 0, 320, 16], [0, 48, 32, 16], [288, 48, 32, 16], [0, 160, 32, 16]))
    expect(found.kind === 'areas' ? found.areas : found).toEqual([
      { x: 0, y: 0, width: 0.5, height: 0.2 },
      { x: 0, y: 0.5, width: 0.05, height: expect.closeTo(0.05) },
    ])
  })

  it('keeps a box inside a picture whose side is no whole number of cells', () => {
    const found = pictureDiff(picture(100, 100), picture(100, 100, [90, 90, 10, 10]))
    expect(found.kind === 'areas' ? found.areas.map(area => [area.x + area.width, area.y + area.height]) : found).toEqual([[1, 1]])
  })

  it('names two sizes instead of outlining everything', () => {
    expect(pictureDiff(picture(320, 160), picture(320, 176))).toEqual({ kind: 'sizes' })
  })

  it('says when most of the picture changed, and when nothing did', () => {
    expect(pictureDiff(picture(320, 160), picture(320, 160, [0, 0, 320, 120]))).toEqual({ kind: 'most' })
    expect(pictureDiff(picture(320, 160), picture(320, 160))).toEqual({ kind: 'same' })
  })

  it('ignores the noise of an encoder: a faint shade everywhere, and a lone pixel', () => {
    const shaded = picture(320, 160)
    const faint = { ...shaded, data: Uint8ClampedArray.from(shaded.data, value => value - 10) }
    expect(pictureDiff(shaded, faint)).toEqual({ kind: 'same' })
    expect(pictureDiff(shaded, picture(320, 160, [50, 50, 1, 1]))).toEqual({ kind: 'same' })
  })

  it('joins close areas when there are too many to read', () => {
    const dots = Array.from({ length: 40 }, (_, index) => [(index % 10) * 64, Math.floor(index / 10) * 64, 8, 8] as const)
    const found = pictureDiff(picture(640, 640), picture(640, 640, ...dots))
    expect(found.kind).toBe('areas')
    expect(found.kind === 'areas' ? found.areas.length : 0).toBeLessThanOrEqual(12)
  })
})
