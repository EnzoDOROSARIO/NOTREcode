/**
 * Strips `//` and `/* *\/` comments and trailing commas from JSONC text, leaving string contents alone: a `//` inside
 * `"https://…"` is part of the value, not a comment. opencode writes its configuration in this dialect.
 */
export const stripJsonComments = (text: string): string => {
  const out: Array<string> = []
  /** Where a comma outside a string sits; dropped when the next significant character closes the object or array. */
  let commaAt = -1
  let index = 0
  let inString = false
  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (inString) {
      out.push(char)
      if (char === '\\') {
        out.push(next ?? '')
        index += 2
        continue
      }
      if (char === '"') inString = false
      index += 1
      continue
    }
    if (char === '"') {
      inString = true
      commaAt = -1
      out.push(char)
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 2
      continue
    }
    if (char === ',') {
      commaAt = out.length
      out.push(char)
      index += 1
      continue
    }
    if (char === '}' || char === ']') {
      if (commaAt !== -1) out[commaAt] = ''
      commaAt = -1
      out.push(char)
      index += 1
      continue
    }
    if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r') commaAt = -1
    out.push(char)
    index += 1
  }
  return out.join('')
}
