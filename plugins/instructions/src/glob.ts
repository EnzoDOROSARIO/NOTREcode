const escapeRegex = (text: string): string => text.replace(/[.+^${}()|\\]/g, '\\$&')

const braceEnd = (pattern: string, start: number): number => {
  let depth = 0
  for (let index = start; index < pattern.length; index++) {
    if (pattern[index] === '{') depth++
    if (pattern[index] === '}') depth--
    if (depth === 0) return index
  }
  return -1
}

const splitTopLevel = (text: string): Array<string> => {
  const parts: Array<string> = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '{') depth++
    if (char === '}') depth--
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

const toRegexSource = (pattern: string): string => {
  let source = ''
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index] ?? ''
    if (pattern.startsWith('**/', index)) {
      source += '(?:.*/)?'
      index += 3
      continue
    }
    if (pattern.startsWith('/**', index) && index + 3 === pattern.length) {
      source += '(?:/.*)?'
      index += 3
      continue
    }
    if (pattern.startsWith('**', index)) {
      source += '.*'
      index += 2
      continue
    }
    if (char === '*') {
      source += '[^/]*'
      index++
      continue
    }
    if (char === '?') {
      source += '[^/]'
      index++
      continue
    }
    if (char === '[') {
      const close = pattern.indexOf(']', index + 1)
      if (close === -1) return '(?!)'
      const body = pattern
        .slice(index + 1, close)
        .replace(/^!/, '^')
        .replace(/\\/g, '\\\\')
      source += `[${body}]`
      index = close + 1
      continue
    }
    if (char === '{') {
      const close = braceEnd(pattern, index)
      if (close === -1) return '(?!)'
      source += `(?:${splitTopLevel(pattern.slice(index + 1, close))
        .map(toRegexSource)
        .join('|')})`
      index = close + 1
      continue
    }
    source += escapeRegex(char)
    index++
  }
  return source
}

export class Glob {
  /** Patterns that cover every path, so the rule applies even before any file is touched. */
  static readonly matchesEverything = (pattern: string): boolean => {
    const trimmed = pattern.trim().replace(/^\.?\//, '')
    return trimmed === '**' || trimmed === '**/*'
  }

  /**
   * Compiles one gitignore-style glob for `/`-separated paths relative to a base directory: `**` crosses directories,
   * `*` and `?` do not, `{a,b}` alternates and `[abc]` is a class. A pattern without `/` matches a basename at any depth;
   * a leading `/` anchors it to the base. A malformed pattern matches nothing.
   */
  static readonly compile = (pattern: string): ((relativePath: string) => boolean) => {
    const trimmed = pattern.trim().replace(/^\.\//, '')
    const anchored = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed.includes('/') ? trimmed : `**/${trimmed}`
    const regex = new RegExp(`^${toRegexSource(anchored)}$`)
    return relativePath => regex.test(relativePath)
  }

  /** Splits a comma-separated `applyTo` value, keeping commas inside `{…}` alternations. */
  static readonly splitPatterns = (value: string): Array<string> =>
    splitTopLevel(value)
      .map(part => part.trim())
      .filter(part => part.length > 0)
}
