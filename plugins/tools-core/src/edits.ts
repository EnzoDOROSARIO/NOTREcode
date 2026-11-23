/**
 * Literal edits with a whitespace-tolerant fallback.
 * Ported from ~/dev/dshfiles/plugins/@dshfiles/apply-patch/src/apply-edits.ts (MIT, same author).
 */
import type { AnchorCandidate, Edit } from './contracts.ts'

export interface EditsOutcome {
  readonly content: string
  readonly exact: number
  readonly fuzzy: number
}

export interface EditsFailure {
  readonly kind: 'empty-old' | 'missing' | 'ambiguous'
  readonly edit: number
  readonly lines: ReadonlyArray<number>
  readonly candidates: ReadonlyArray<AnchorCandidate>
}

export type EditsResult = { readonly ok: true; readonly value: EditsOutcome } | { readonly ok: false; readonly error: EditsFailure }

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** Every whitespace run in the needle matches any whitespace run, which absorbs reindents and moved line breaks. */
const whitespacePattern = (old: string): RegExp | undefined => {
  const trimmed = old.trim()
  return trimmed.length === 0 ? undefined : new RegExp(trimmed.split(/\s+/u).map(escapeRegExp).join('\\s+'), 'gu')
}

/** `starts` ascend, so one forward pass counts the line of each. */
const lineNumbersAt = (content: string, starts: ReadonlyArray<number>): ReadonlyArray<number> => {
  const lines: Array<number> = []
  let line = 1
  let cursor = 0
  for (const start of starts) {
    for (; cursor < start; cursor += 1) if (content[cursor] === '\n') line += 1
    lines.push(line)
  }
  return lines
}

const textAt = (content: string, lines: ReadonlyArray<number>): ReadonlyArray<AnchorCandidate> => {
  const all = content.split('\n')
  return lines.slice(0, 3).flatMap(line => {
    const text = all[line - 1]
    return text === undefined ? [] : [{ line, text: text.trim().slice(0, 100) }]
  })
}

/** Lines sharing the most words with a missing anchor, so the retry copies a real anchor instead of guessing twice. */
const nearestLines = (content: string, needle: string): ReadonlyArray<AnchorCandidate> => {
  const words = [...new Set(needle.toLowerCase().match(/[a-z0-9_$]+/gu) ?? [])].filter(word => word.length > 2)
  if (words.length === 0) return []
  return content
    .split('\n')
    .map((text, index) => ({ line: index + 1, text, score: words.filter(word => text.toLowerCase().includes(word)).length }))
    .filter(candidate => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.line - right.line)
    .slice(0, 3)
    .map(candidate => ({ line: candidate.line, text: candidate.text.trim().slice(0, 100) }))
}

interface Span {
  readonly start: number
  readonly end: number
}

const exactSpans = (content: string, needle: string): ReadonlyArray<Span> => {
  const spans: Array<Span> = []
  for (let at = content.indexOf(needle); at !== -1; at = content.indexOf(needle, at + needle.length)) spans.push({ start: at, end: at + needle.length })
  return spans
}

const fuzzySpans = (content: string, needle: string): ReadonlyArray<Span> => {
  const pattern = whitespacePattern(needle)
  return pattern === undefined ? [] : [...content.matchAll(pattern)].map(match => ({ start: match.index, end: match.index + match[0].length }))
}

const replaceSpans = (content: string, spans: ReadonlyArray<Span>, replacement: string): string => {
  const parts: Array<string> = []
  let cursor = 0
  for (const span of spans) {
    parts.push(content.slice(cursor, span.start), replacement)
    cursor = span.end
  }
  parts.push(content.slice(cursor))
  return parts.join('')
}

const applyOne = (content: string, edit: Edit, index: number): EditsResult => {
  if (edit.old.length === 0) return { ok: false, error: { kind: 'empty-old', edit: index, lines: [], candidates: [] } }
  const exact = exactSpans(content, edit.old)
  const spans = exact.length > 0 ? exact : fuzzySpans(content, edit.old)
  if (spans.length === 0) return { ok: false, error: { kind: 'missing', edit: index, lines: [], candidates: nearestLines(content, edit.old) } }
  if (spans.length > 1 && edit.replaceAll !== true) {
    const lines = lineNumbersAt(
      content,
      spans.map(span => span.start),
    )
    return { ok: false, error: { kind: 'ambiguous', edit: index, lines, candidates: textAt(content, lines) } }
  }
  const selected = edit.replaceAll === true ? spans : spans.slice(0, 1)
  const fuzzy = exact.length === 0
  return { ok: true, value: { content: replaceSpans(content, selected, edit.new), exact: fuzzy ? 0 : selected.length, fuzzy: fuzzy ? selected.length : 0 } }
}

/**
 * Applies literal edits in order to one file. Exact matches win; without one, the needle is retried with every
 * whitespace run widened. CRLF files keep their line endings.
 */
export const applyEdits = (content: string, edits: ReadonlyArray<Edit>): EditsResult => {
  const crlf = content.includes('\r\n')
  const normalize = (text: string) => (crlf ? text.replace(/\r\n/gu, '\n') : text)
  let next = normalize(content)
  let exact = 0
  let fuzzy = 0
  for (const [index, edit] of edits.entries()) {
    const normalized: Edit = { ...edit, old: normalize(edit.old), new: normalize(edit.new) }
    if (normalized.old.length > 0 && normalized.old === normalized.new) continue
    const result = applyOne(next, normalized, index)
    if (!result.ok) return result
    next = result.value.content
    exact += result.value.exact
    fuzzy += result.value.fuzzy
  }
  return { ok: true, value: { content: crlf ? next.replace(/\n/gu, '\r\n') : next, exact, fuzzy } }
}

export const editHint = (failure: EditsFailure): string => {
  switch (failure.kind) {
    case 'empty-old':
      return 'An empty `old` matches nothing: quote the text to replace, or use fs.write to create a file.'
    case 'missing':
      return failure.candidates.length > 0
        ? `\`old\` was not found. Re-read the file with fs.read and copy the anchor from one of the candidate lines (${failure.candidates.map(candidate => candidate.line).join(', ')}).`
        : '`old` was not found. Re-read the file with fs.read and copy an exact anchor.'
    case 'ambiguous':
      return `\`old\` matches ${failure.lines.length} places (lines ${failure.lines.join(', ')}). Add surrounding lines to make it unique, or set replaceAll: true to change every one.`
  }
}
