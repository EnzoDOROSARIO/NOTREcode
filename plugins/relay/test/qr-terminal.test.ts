import { assert, describe, it } from '@effect/vitest'
import * as jsqr from 'jsqr'
import { PairingLinks } from '../src/link.ts'
import { qrModules, terminalQr } from '../src/qr.ts'

/**
 * `plans/17-verification-debt.md` RL1: "a phone camera reads the terminal QR code `notre pair` prints". `qr.test.ts`
 * decodes the module matrix, which is the encoder agreeing with itself; the QR somebody points a camera at is the
 * glyphs `notre pair` actually prints. So this file reads those glyphs back into modules, rasterizes them into pixels and
 * hands the pixels to jsQR: the only thing that reaches the decoder is what the terminal showed.
 */
const link = PairingLinks.format('https://app.notrecode.test/', {
  relay: 'wss://relay.notrecode.test',
  rendezvous: 'Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4',
  installation: 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
  pairing: 'p_AAECAwQFBgcICQoL',
  secret: 'q2hKt8Kq3nV1dWYb0-3x6l4Q4c8yZy1t8w9zA6Q2bXk',
})

/**
 * uqr's compact palette, copied from `renderUnicodeCompact` in `node_modules/uqr/dist/index.mjs`: `WHITE_ALL` `\u2588`,
 * `WHITE_BLACK` `\u2580`, `BLACK_WHITE` `\u2584`, `BLACK_ALL` ` `. One character is one module column by two module rows,
 * and a half block is *inked* where the module is light (`WHITE_ALL` is two light modules), so each entry is "the top
 * half is inked, the bottom half is inked".
 */
const glyphs: ReadonlyMap<string, readonly [boolean, boolean]> = new Map([
  ['\u2588', [true, true]],
  ['\u2580', [true, false]],
  ['\u2584', [false, true]],
  [' ', [false, false]],
])

/** The printed glyphs as modules, in glyph order: `true` where the terminal inks that half. */
const printedModules = (): ReadonlyArray<ReadonlyArray<boolean>> => {
  const halves = terminalQr(link)
    .split('\n')
    .map(row =>
      Array.from(row, character => {
        const glyph = glyphs.get(character)
        assert.isDefined(glyph, `the terminal QR printed ${JSON.stringify(character)}, which is not one of uqr's four glyphs`)
        return glyph ?? ([false, false] as const)
      }),
    )
  return halves.flatMap(row => [row.map(([top]) => top), row.map(([, bottom]) => bottom)])
}

/** The modules as RGBA pixels at `scale` pixels a module, painting ``dark``-valued modules black. */
const pixels = (modules: ReadonlyArray<ReadonlyArray<boolean>>, dark: boolean, scale = 4) => {
  const width = modules[0]?.length ?? 0
  const height = modules.length
  const image = new Uint8ClampedArray(width * scale * height * scale * 4)
  for (let y = 0; y < height * scale; y++)
    for (let x = 0; x < width * scale; x++) {
      const offset = (y * width * scale + x) * 4
      const value = (modules[Math.floor(y / scale)]?.[Math.floor(x / scale)] === true) === dark ? 0 : 255
      image.fill(value, offset, offset + 3)
      image[offset + 3] = 255
    }
  // jsqr is CommonJS with an `export default` typing: under Node ESM the function sits one `default` deeper.
  return jsqr.default.default(image, width * scale, height * scale)?.data
}

describe('the terminal QR a phone camera reads', () => {
  it('decodes the printed glyphs back to the link, whichever polarity the terminal draws', () => {
    const modules = printedModules()
    assert.strictEqual(pixels(modules, true), link, 'inked halves black')
    assert.strictEqual(pixels(modules, false), link, 'inked halves white, which is what a dark terminal shows')
  })

  it('prints the module matrix `qrModules` encodes, one column by two rows, inked where the module is light', () => {
    const modules = qrModules(link)
    const printed = printedModules()
    // A matrix with an odd number of rows leaves uqr's last character half empty, drawn as `BLACK_ALL` (not inked).
    assert.isAtMost(printed.length, modules.length + 1)
    assert.deepStrictEqual(
      printed.slice(0, modules.length).map(row => row.map(inked => !inked)),
      modules,
    )
    assert.isTrue(
      printed.slice(modules.length).every(row => row.every(inked => !inked)),
      'a trailing half row is uninked, so it can only follow a quiet-zone row',
    )
  })

  it('keeps the quiet zone the decoder needs: two light modules on every side', () => {
    const size = qrModules(link).length
    const printed = printedModules().slice(0, size)
    // `qr.ts` asks uqr for `border: 2`, four modules of light quiet zone a camera needs to find the symbols.
    const quiet = 2
    for (let index = 0; index < size; index++)
      for (let edge = 0; edge < quiet; edge++) {
        assert.isTrue(printed[edge]?.[index], `row ${edge} carries a dark module at column ${index}: the quiet zone shrank`)
        assert.isTrue(printed[size - 1 - edge]?.[index], `row ${size - 1 - edge} carries a dark module at column ${index}`)
        assert.isTrue(printed[index]?.[edge], `column ${edge} carries a dark module at row ${index}`)
        assert.isTrue(printed[index]?.[size - 1 - edge], `column ${size - 1 - edge} carries a dark module at row ${index}`)
      }
  })
})
