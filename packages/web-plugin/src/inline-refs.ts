/**
 * What a message names inline, as data and with no framework or styles, so the thread view reads the images a message
 * names without loading the Markdown renderer: the inline Markdown tokens (code, strong, links), and the refs drawn
 * beside them (`markdown-view.ts`).
 */

const linkToken = /^\[([^\]\n]*)\]\(([^()\s]+)(?:\s+"[^"]*")?\)$/
const inlineToken = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]*\]\([^()\s]+(?:\s+"[^"]*")?\))/

const scheme = /^[a-z][a-z0-9+.-]*:/i

/**
 * What a message names inline beside its Markdown: a `<scheme>:<value>` token a plugin draws (`jj:kxqpmzvw`, the
 * timeline's `markdown.inline:<scheme>` slot), or an image — an `artifact:` uri, or a path or http(s) URL ending in an
 * image extension — whose preview and gallery the timeline owns.
 */
export type InlineRef =
  | { readonly _tag: 'Token'; readonly scheme: string; readonly value: string }
  | { readonly _tag: 'Image'; readonly uri: string; readonly name: string }

const imageExtension = /\.(?:png|jpe?g|webp|gif)$/i
const artifactUri = /^artifact:[\w-]{8,}$/
const tokenRef = /^([a-z][a-z0-9-]*):([A-Za-z0-9](?:[\w.@/+-]*[\w@])?)$/

/**
 * The refs a plain run of text holds, as one capturing group so `split` keeps them: an image URL, an artifact uri, an
 * image path, then a token. A path or token never starts inside a word, a path or a URL (the look-behind), so
 * `src/a.ts:12` and the middle of `https://…` stay text.
 */
const bareRef =
  /((?<![\w/.:@-])https?:\/\/[^\s<>()`"']+\.(?:png|jpe?g|webp|gif)\b|(?<![\w/.:@-])artifact:[\w-]{8,}|(?<![\w/.:@~-])(?:~|\.{1,2})?\/?(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:png|jpe?g|webp|gif)\b|(?<![\w/.:@-])[a-z][a-z0-9-]*:[A-Za-z0-9](?:[\w.@/+-]*[\w@])?)/

/** The last segment of a path or URL, decoded: what a preview and the gallery name an image by. */
const nameOf = (uri: string): string => {
  const last =
    uri
      .replace(/[?#].*$/u, '')
      .split('/')
      .at(-1) ?? uri
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/** An image a link target or a code span names, or null. */
const imageRefOf = (target: string): Extract<InlineRef, { _tag: 'Image' }> | null => {
  const uri = target.trim()
  if (uri === '' || /\s/u.test(uri)) return null
  if (artifactUri.test(uri)) return { _tag: 'Image', uri, name: uri }
  if (!imageExtension.test(uri.replace(/[?#].*$/u, ''))) return null
  if (/^https?:\/\//iu.test(uri)) return { _tag: 'Image', uri, name: nameOf(uri) }
  // Any other scheme (`file:`, `data:`, `javascript:`) is never read.
  return scheme.test(uri) ? null : { _tag: 'Image', uri, name: nameOf(uri) }
}

/** What one code span or bare match is: an image, a `<scheme>:<value>` token, or nothing (it stays text). */
const inlineRefOf = (text: string): InlineRef | null => {
  const image = imageRefOf(text)
  if (image !== null) return image
  const token = tokenRef.exec(text)
  return token === null ? null : { _tag: 'Token', scheme: token[1] ?? '', value: token[2] ?? '' }
}

/**
 * Every image a message names, in the order it names them, once each: Markdown links, code spans and bare paths or
 * URLs. The thread view adds them to what the gallery walks.
 */
const imageRefsOf = (text: string): ReadonlyArray<{ readonly uri: string; readonly name: string }> => {
  const found = new Map<string, string>()
  const add = (ref: InlineRef | null) => {
    if (ref?._tag === 'Image' && !found.has(ref.uri)) found.set(ref.uri, ref.name)
  }
  for (const piece of text.split(inlineToken)) {
    if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) add(inlineRefOf(piece.slice(1, -1)))
    else if (linkToken.test(piece)) add(imageRefOf(linkToken.exec(piece)?.[2] ?? ''))
    // `split` puts the captured refs at the odd indexes.
    else piece.split(bareRef).forEach((part, index) => add(index % 2 === 1 ? inlineRefOf(part) : null))
  }
  return [...found].map(([uri, name]) => ({ uri, name }))
}

/** The inline tokens and refs of a message, for the Markdown renderer and the thread view's gallery. */
export class InlineRefs {
  /** A whole Markdown link: its label and its target. */
  static readonly link = linkToken
  /** Splits a line into code spans, `**strong**` and links, kept by `split`. */
  static readonly inline = inlineToken
  static readonly bare = bareRef
  static readonly imageOf = imageRefOf
  static readonly of = inlineRefOf
  static readonly imagesOf = imageRefsOf
}
