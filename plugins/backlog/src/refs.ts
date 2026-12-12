/**
 * `b:<id>` references, ported from `@dshfiles/backlog` `src/backlog-reference.ts` and `src/short-alias.ts` (MIT, same
 * author). An item id is 4 or 5 lowercase Crockford base32 characters with at least one letter, so `b:k3f9` is a link
 * and `b:todo`, `b:12ties` or `rb:k3f9` are not. Delta from upstream: no legacy numeric ids (notrecode never had them),
 * and minting takes its randomness as an argument so the store can draw it from Effect's `Random`.
 */

/** Crockford base32 in lowercase: no `i`, `l`, `o` or `u`. */
const shortAlphabet = '0123456789abcdefghjkmnpqrstvwxyz'

const itemIdPattern = /^[0-9a-hjkmnp-tv-z]{4,5}$/u
const itemReference = /(?<![\w/])b:([0-9A-Za-z]{4,5})(?!\w)/gu
const hasLetter = /[a-z]/u
/** Aliases grow to five characters once a fifth of the four-character space is taken, so a random draw rarely collides. */
const growAt = Math.floor(shortAlphabet.length ** 4 / 5)

/** The item id a written token names (with or without `b:`, any case), or undefined when it cannot name an item. */
const parseItemRef = (raw: string): string | undefined => {
  const lower = raw.trim().replace(/^b:/u, '').toLowerCase()
  return itemIdPattern.test(lower) && hasLetter.test(lower) ? lower : undefined
}

/** The distinct item ids a text references, in order of first appearance. */
const itemRefsIn = (text: string): ReadonlyArray<string> => {
  const found = new Set<string>()
  for (const match of text.matchAll(itemReference)) {
    const ref = parseItemRef(match[1] ?? '')
    if (ref !== undefined) found.add(ref)
  }
  return [...found]
}

/** A fresh id no item holds; `pick(bound)` returns an integer in `[0, bound)`. */
const mintItemId = (input: { readonly taken: ReadonlySet<string>; readonly pick: (bound: number) => number }): string => {
  const length = input.taken.size >= growAt ? 5 : 4
  for (;;) {
    const candidate = Array.from({ length }, () => shortAlphabet[input.pick(shortAlphabet.length)] ?? '0').join('')
    if (hasLetter.test(candidate) && !input.taken.has(candidate)) return candidate
  }
}

export class ItemRefs {
  static readonly parse = parseItemRef
  static readonly inText = itemRefsIn
  static readonly mint = mintItemId
}
