import { encode } from 'uqr'
import type { QrCode } from './qr.ts'

/**
 * `text` as the page's QR code (`qr.ts`): `uqr`'s matrix at error correction M, each row's runs of dark modules one
 * path segment, drawn with crisp edges. A view imports this module when it has a link to encode, so the encoder stays
 * out of every chunk that only draws a code.
 */
export const encodeQr = (text: string): QrCode => {
  const { data, size } = encode(text, { ecc: 'M', border: 0 })
  const runs = data.flatMap((row, y) => {
    const segments: Array<string> = []
    let start = -1
    for (let x = 0; x <= size; x += 1) {
      const dark = x < size && row[x] === true
      if (dark && start < 0) start = x
      if (!dark && start >= 0) {
        segments.push(`M${start} ${y}h${x - start}v1h-${x - start}z`)
        start = -1
      }
    }
    return segments
  })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path d="${runs.join('')}"/></svg>`
  return { mask: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`, modules: size }
}
