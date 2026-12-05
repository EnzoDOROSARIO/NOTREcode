/**
 * Streaming output masking, as `op run` does: every known value is replaced by `[redacted:NAME]` in each output stream.
 * A chunk boundary can split a value, so the masker holds back the longest tail that could still be the start of one
 * and emits it with the next chunk (or at `flush`). Values shorter than four characters are not masked: they would
 * mangle ordinary output and protect nothing.
 */
export const makeMasker = (values: ReadonlyArray<{ readonly name: string; readonly value: string }>) => {
  const known = values.filter(each => each.value.length >= 4).toSorted((left, right) => right.value.length - left.value.length)
  const longest = known[0]?.value.length ?? 0
  let pending = ''

  const replace = (text: string) => known.reduce((masked, each) => masked.replaceAll(each.value, `[redacted:${each.name}]`), text)

  /** How many trailing characters could begin a value: those wait for the next chunk. */
  const heldBack = (text: string) => {
    for (let length = Math.min(longest - 1, text.length); length > 0; length -= 1) {
      const tail = text.slice(-length)
      if (known.some(each => each.value.startsWith(tail))) return length
    }
    return 0
  }

  const push = (chunk: string): string => {
    if (known.length === 0) return chunk
    const masked = replace(pending + chunk)
    const keep = heldBack(masked)
    pending = masked.slice(masked.length - keep)
    return masked.slice(0, masked.length - keep)
  }

  const flush = (): string => {
    const rest = replace(pending)
    pending = ''
    return rest
  }

  return { push, flush }
}
