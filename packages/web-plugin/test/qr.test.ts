import { assert, describe, it } from '@effect/vitest'
import { encode } from 'uqr'
import { encodeQr } from '../src/qr-encode.ts'
import { qrModulePixels } from '../src/qr.ts'

/**
 * The page's QR code (owner round 40: "the QR code looks so bad"): the mask must be exactly the encoder's matrix, drawn
 * with crisp edges, and each module a whole number of pixels, at least 4, so a camera reads it and no module blurs.
 */

const link = 'https://mates.tail1234.ts.net:7340/?thread=4b2b40d1-9f7e-4a77-9a4e-2f2f1c1b0e11#login=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'

/** The mask's path back into rows of dark modules. */
const matrixOf = (mask: string, size: number) => {
  const svg = decodeURIComponent(/data:image\/svg\+xml,([^"]+)/u.exec(mask)?.[1] ?? '')
  const rows = Array.from({ length: size }, () => Array.from({ length: size }, () => false))
  for (const [, x, y, width] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/gu))
    for (let column = Number(x); column < Number(x) + Number(width); column += 1) {
      const row = rows[Number(y)]
      if (row !== undefined) row[column] = true
    }
  return { svg, rows }
}

describe('the page QR code', () => {
  it('draws exactly the encoder’s modules, with no quiet zone baked in and crisp edges', () => {
    const code = encodeQr(link)
    const expected = encode(link, { ecc: 'M', border: 0 })
    assert.strictEqual(code.modules, expected.size)
    const { svg, rows } = matrixOf(code.mask, code.modules)
    assert.include(svg, 'shape-rendering="crispEdges"')
    assert.include(svg, `viewBox="0 0 ${expected.size} ${expected.size}"`)
    assert.deepStrictEqual(rows, expected.data)
  })

  it('gives each module a whole number of pixels, never under 4, near a 176 px code', () => {
    for (const modules of [21, 25, 33, 41, 49, 57]) {
      const pixels = qrModulePixels(modules)
      assert.isTrue(Number.isInteger(pixels), `${modules} modules: ${pixels} px`)
      assert.isAtLeast(pixels, 4)
      if (modules * 4 <= 176) assert.isAtMost(modules * pixels, 176)
    }
  })
})
