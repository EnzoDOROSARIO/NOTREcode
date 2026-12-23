/** The hash as the eight lowercase hex digits an operation version, a record or a file name stores. */
const padded = (hash: number): string => (hash >>> 0).toString(16).padStart(8, '0')

/**
 * FNV-1a, the workspace's content address: a short, stable value that tells two texts apart — never a security digest.
 * It is the one home of the algorithm and its constants; every module that hashes content imports from here instead of
 * writing the mixing loop again.
 */
export class ContentHash {
  /** The FNV-1a prime, which some call sites also use as a second offset basis. */
  static readonly prime = 0x01000193

  /**
   * 32 bits over the text's UTF-16 code units. `basis` is the offset basis, so a second independent hash of the same
   * text starts from another one.
   */
  static readonly of = (text: string, basis = 0x811c9dc5): number => {
    let hash = basis
    for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
    return hash >>> 0
  }

  /**
   * `of` in eight hex digits: the spelling most call sites store. `basis` continues a hash: `short(b, of(a))` is
   * `short(a + b)`, so a caller hashes a long text piece by piece without building it.
   */
  static readonly short = (text: string, basis?: number): string => padded(ContentHash.of(text, basis))

  /**
   * 64 bits: two 32-bit FNV-1a hashes over different offset bases, in one pass over the text. What a run record stores
   * for prompts and tool definitions, and what a decision keys on.
   */
  static readonly long = (text: string): string => {
    let first = 0x811c9dc5
    let second = 0x050c5d1f
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index)
      first = Math.imul(first ^ code, 0x01000193)
      second = Math.imul(second ^ code, 0x01000193)
    }
    return `${padded(first)}${padded(second)}`
  }
}
