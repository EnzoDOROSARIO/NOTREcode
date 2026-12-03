/**
 * The `@` mention grammar a composer shares with the agent loop: the token it inserts for a file in the thread's
 * workspace, a thread, an agent, a skill or a backlog item, and how a text is read back. The loop resolves files,
 * threads and agents; the skills and backlog plugins resolve their own kinds (`agent.context.inject`). No imports: the web and the terminal composer both load
 * this module without dragging the loop's runtime into their chunk.
 */
/** The kinds a mention names, in the order a composer offers them: the one list a schema or a menu is built from. */
const mentionKinds = ['file', 'thread', 'agent', 'skill', 'backlog'] as const

export type MentionKind = (typeof mentionKinds)[number]

/** DSH's short prefixes a person types to narrow the list (`@t:`, `@f:`, `@b:`); the inserted token spells the kind out. */
const aliases = { t: 'thread', f: 'file', b: 'backlog' } as const satisfies Readonly<Record<string, MentionKind>>

export interface Mention {
  readonly kind: MentionKind
  readonly target: string
}

/** A mention and where its token stands in the text: `[start, end)`. */
export interface MentionSpan extends Mention {
  readonly start: number
  readonly end: number
}

/**
 * A mention in prose: `@` at the start of a word, then `kind:target`, ending where a sentence does. A target holds no
 * whitespace, so the token ends at one — a space in a path travels as `%20` (`token` writes it that way).
 */
const tokenPattern = /(?:^|[\s([{"'])@(file|thread|agent|skill|backlog):([^\s)\]},;'"]+)/gu

/** The mention being typed, from its `@` to the end of the text: what a completion list belongs to. */
const typingPattern = /(?:^|[\s([{"'])@([^\s)\]},;'"]*)$/u

const kindOf = (value: string | undefined): MentionKind | undefined => mentionKinds.find(kind => kind === value)

const escapeTarget = (target: string) => target.replaceAll('%', '%25').replaceAll(' ', '%20')

const unescapeTarget = (target: string) => target.replaceAll('%20', ' ').replaceAll('%25', '%')

/** The mention grammar: what a composer inserts, what it completes, and how the loop reads a text back. */
export class Mentions {
  /** The token a composer inserts when someone picks a row. */
  static readonly token = (mention: Mention): string => `@${mention.kind}:${escapeTarget(mention.target)}`

  /** Every mention in a text, in reading order, each one once. */
  static readonly parse = (text: string): ReadonlyArray<Mention> => {
    const seen = new Set<string>()
    const mentions: Array<Mention> = []
    for (const match of text.matchAll(tokenPattern)) {
      const kind = kindOf(match[1])
      const raw = match[2] ?? ''
      if (kind === undefined || raw === '') continue
      const target = unescapeTarget(raw)
      const key = `${kind}:${target}`
      if (seen.has(key)) continue
      seen.add(key)
      mentions.push({ kind, target })
    }
    return mentions
  }

  /**
   * Every token in a text where it stands, repeats included: `start` is its `@`, `end` is one past its last character, so
   * `text.slice(start, end)` is the token as written. What a composer draws as a chip and keeps whole while editing.
   */
  static readonly spans = (text: string): ReadonlyArray<MentionSpan> => {
    const spans: Array<MentionSpan> = []
    for (const match of text.matchAll(tokenPattern)) {
      const kind = kindOf(match[1])
      const raw = match[2] ?? ''
      if (kind === undefined || raw === '') continue
      const end = match.index + match[0].length
      spans.push({ kind, target: unescapeTarget(raw), start: end - kind.length - raw.length - 2, end })
    }
    return spans
  }

  /**
   * What has been typed after the `@` whose list is open: `see @src/ma` → `src/ma`, `''` right after the `@`, and null
   * once the mention ended (a space after a complete token, or text that mentions nothing).
   */
  static readonly queryOf = (text: string): string | null => {
    const match = typingPattern.exec(text)
    return match === null ? null : unescapeTarget(match[1] ?? '')
  }

  /** The target being typed, without its kind prefix (`@file:src/ma` and `@f:src/ma` → `src/ma`). */
  static readonly targetOf = (query: string): string => {
    const match = /^(?:file|thread|agent|skill|backlog|t|f|b):(.*)$/u.exec(query)
    return match === null ? query : (match[1] ?? '')
  }

  /** The kind a typed prefix narrows the list to (`@thread:` or `@t:` → `thread`), or null for a bare `@`. */
  static readonly typedKind = (query: string): MentionKind | null => {
    const named = /^([a-z]+):/u.exec(query)?.[1] ?? ''
    return kindOf(named) ?? Object.entries(aliases).find(([alias]) => alias === named)?.[1] ?? null
  }

  /** The text with what was being typed replaced by the picked mention (`see @src/ma` → `see @file:src/main.ts `). */
  static readonly replace = (input: { readonly text: string; readonly mention: Mention; readonly tail: string }): string => {
    const match = typingPattern.exec(input.text)
    if (match === null) return `${input.text}${Mentions.token(input.mention)}${input.tail}`
    const start = input.text.length - match[0].length + (match[0].length - (match[1]?.length ?? 0) - 1)
    return `${input.text.slice(0, start)}${Mentions.token(input.mention)}${input.tail}`
  }
}
