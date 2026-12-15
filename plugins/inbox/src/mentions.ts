import type { ParticipantKind } from '@notrecode/kernel/invocation'

/**
 * One participant a mention can resolve to. `name` is the spelling people type after `@`; it defaults to `id`, so an
 * agent called `claude` is mentioned as `@claude` even when no directory entry names it.
 */
export interface MentionCandidate {
  readonly id: string
  readonly kind: ParticipantKind
  readonly name?: string
  readonly installation?: string
}

/**
 * Characters a mention may contain. Unicode letters and digits are allowed (names are not ASCII-only), but not the
 * punctuation that usually follows a mention in prose (`@alice,`, `@bob.`).
 */
const mentionPattern = /(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}][\p{L}\p{N}._-]*)/gu
const trailingPunctuation = /[._-]+$/u

/**
 * The participants a text mentions, as written: unique tokens in order of first appearance. Pure and case-preserving;
 * `resolveMentions` decides which of them name a known participant. An email address (`bob@example.com`) is not a
 * mention, because a mention must start a word.
 */
export const parseMentions = (text: string): ReadonlyArray<string> => {
  const tokens = new Set<string>()
  for (const match of text.matchAll(mentionPattern)) {
    const token = match[1]
    if (token === undefined) continue
    const cleaned = token.replace(trailingPunctuation, '')
    if (cleaned.length > 0) tokens.add(cleaned)
  }
  return [...tokens]
}

/**
 * The candidates a text mentions, deduplicated by id. A token names a candidate by its exact id first, and only then by
 * a display name case-insensitively, so `@bob` and `@Bob` both reach `{ id: 'bob', name: 'Bob' }` while a participant
 * whose display name happens to spell another participant's id can never steal that mention. Among several candidates
 * sharing a display name the first one wins, so one token never fans out. A token nobody matches is ignored: a typo
 * must not create a phantom inbox.
 */
export const resolveMentions = (options: { readonly text: string; readonly candidates: ReadonlyArray<MentionCandidate> }): ReadonlyArray<MentionCandidate> => {
  const tokens = parseMentions(options.text)
  if (tokens.length === 0) return []
  // Built once, in candidate order, first entry winning: an exact id is a different lookup from a display name, and
  // merging them let candidate order decide which participant a collision reaches.
  const byId = new Map<string, MentionCandidate>()
  const byDisplayName = new Map<string, MentionCandidate>()
  for (const entry of options.candidates) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry)
    const displayName = (entry.name ?? entry.id).toLowerCase()
    if (!byDisplayName.has(displayName)) byDisplayName.set(displayName, entry)
  }
  const matched = new Map<string, MentionCandidate>()
  for (const token of tokens) {
    const candidate = byId.get(token) ?? byDisplayName.get(token.toLowerCase())
    if (candidate !== undefined && !matched.has(candidate.id)) matched.set(candidate.id, candidate)
  }
  return [...matched.values()]
}
