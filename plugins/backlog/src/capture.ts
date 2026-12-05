import type { Priority } from './contracts.ts'

/**
 * dshfiles' capture grammar (`~/dev/dshfiles/plugins/@dshfiles/backlog` README, "Capture"), for brain dumps: a kind
 * prefix (`bug:`, `idea:`, `note:`, `question:`, `task:`/`todo:`) becomes a tag, `!1`–`!4` as a word of its own is
 * Linear's P1–P4, `#tag` adds a tag, and a first line ending in `?` is a question. A text whose every non-empty line is
 * a list entry (`-`, `*`, `1.`, `[ ]`) is one item per entry; any other text is one item, its first line the title and
 * the rest the body. `b:<id>` stays in the text, where the backlog links it.
 */

interface CapturedItem {
  readonly title: string
  readonly body: string
  readonly priority: Priority | undefined
  readonly tags: ReadonlyArray<string>
}

const kinds = new Map([
  ['bug', 'bug'],
  ['idea', 'idea'],
  ['note', 'note'],
  ['question', 'question'],
  ['task', 'task'],
  ['todo', 'task'],
])
const priorities = new Map<string, Priority>([
  ['!1', 'urgent'],
  ['!2', 'high'],
  ['!3', 'medium'],
  ['!4', 'low'],
])
const listEntry = /^\s*(?:[-*+]|\d+[.)]|\[[ xX]?\])\s+/u
const kindPrefix = /^(\w+):\s*/u
const tagWord = /^#([\p{L}\p{N}][\p{L}\p{N}._/-]{0,39})$/u

const parseLine = (line: string, body: string): CapturedItem | undefined => {
  const prefix = kindPrefix.exec(line)
  const kind = prefix === null ? undefined : kinds.get(prefix[1]?.toLowerCase() ?? '')
  const rest = kind === undefined ? line : line.slice(prefix?.[0].length ?? 0)
  const tags: Array<string> = kind === undefined ? [] : [kind]
  let priority: Priority | undefined
  const words = rest.split(/\s+/u).filter(word => {
    const level = priorities.get(word)
    if (level !== undefined) {
      priority = level
      return false
    }
    const tag = tagWord.exec(word)?.[1]
    if (tag === undefined) return true
    if (!tags.includes(tag)) tags.push(tag)
    return false
  })
  const title = words.join(' ').trim().slice(0, 200)
  if (title === '') return undefined
  if (kind === undefined && title.endsWith('?')) tags.unshift('question')
  return { title, body, priority, tags: tags.slice(0, 20) }
}

const parse = (text: string): ReadonlyArray<CapturedItem> => {
  const lines = text.split(/\r?\n/u).filter(line => line.trim() !== '')
  if (lines.length === 0) return []
  if (lines.length > 1 && lines.every(line => listEntry.test(line)))
    return lines.flatMap(line => {
      const parsed = parseLine(line.replace(listEntry, '').trim(), '')
      return parsed === undefined ? [] : [parsed]
    })
  const [first = '', ...rest] = lines
  const parsed = parseLine(first.replace(listEntry, '').trim(), rest.join('\n').trim())
  return parsed === undefined ? [] : [parsed]
}

/** A normalised title, so "Fix  the Login!" and "fix the login" read as the same work. */
const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()

export class Capture {
  static readonly parse = parse
  static readonly titleKey = titleKey
}
