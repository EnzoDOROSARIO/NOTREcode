const trailingPunctuation = /[.,;:!?)\]}'"]+$/

/**
 * `@path` references outside code: fenced blocks and inline code spans stay literal, as in Claude Code. An import
 * starts at a line start or after whitespace (so `user@host` is not one) and ends at the first unescaped space;
 * `\ ` keeps a space in the path. Trailing sentence punctuation is not part of the path.
 */
export const extractImports = (body: string): ReadonlyArray<string> => {
  const found: Array<string> = []
  let fence: string | undefined
  for (const line of body.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker !== undefined) {
      if (fence === undefined) fence = marker.slice(0, 3)
      else if (marker.startsWith(fence)) fence = undefined
      continue
    }
    if (fence !== undefined) continue
    const prose = line.replace(/(`+)[\s\S]*?\1/g, ' ')
    for (const match of prose.matchAll(/(?:^|\s)@((?:\\ |[^\s])+)/g)) {
      const target = (match[1] ?? '').replace(/\\ /g, ' ').replace(trailingPunctuation, '')
      if (target.length > 0 && !target.startsWith('@')) found.push(target)
    }
  }
  return [...new Set(found)]
}
