const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

const encodedSize = (code: number, pair: boolean): number => {
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  return pair ? 4 : 3
}

const ellipsis = '…'

/** UTF-8 byte arithmetic on JS strings, ported from optmem-core, so a bound is a real byte budget anywhere. */
export class Utf8 {
  static byteLength(text: string): number {
    let bytes = 0
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index)
      if (code < 0x80) bytes += 1
      else if (code < 0x800) bytes += 2
      else if (isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(index + 1))) {
        bytes += 4
        index++
      } else bytes += 3
    }
    return bytes
  }

  /** Longest prefix of at most `maxBytes` that never splits a code point. */
  static head(text: string, maxBytes: number): string {
    let bytes = 0
    let index = 0
    while (index < text.length) {
      const code = text.charCodeAt(index)
      const pair = isHighSurrogate(code) && isLowSurrogate(text.charCodeAt(index + 1))
      const size = encodedSize(code, pair)
      if (bytes + size > maxBytes) break
      bytes += size
      index += pair ? 2 : 1
    }
    return text.slice(0, index)
  }

  /** Deterministic cut to `maxBytes` including a trailing ellipsis. */
  static clip(text: string, maxBytes: number): string {
    if (maxBytes >= 0 && Utf8.head(text, maxBytes).length === text.length) return text
    return Utf8.head(text, maxBytes - Utf8.byteLength(ellipsis)) + ellipsis
  }

  /** Collapses whitespace so a note always renders on one digest line. */
  static oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
  }
}
