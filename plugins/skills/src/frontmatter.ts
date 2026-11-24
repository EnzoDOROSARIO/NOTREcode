export type FrontmatterValue = string | boolean | ReadonlyArray<string>

export interface ParsedFrontmatter {
  readonly fields: Readonly<Record<string, FrontmatterValue>>
  /** The text after the closing `---`, or the whole text when there is no header. */
  readonly body: string
}

const unquote = (raw: string) => {
  const value = raw.trim()
  const quoted = value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))
  return quoted ? value.slice(1, -1) : value
}

const scalar = (raw: string): FrontmatterValue => {
  const value = raw.trim()
  if (value === 'true') return true
  if (value === 'false') return false
  if (value.startsWith('[') && value.endsWith(']'))
    return value
      .slice(1, -1)
      .split(',')
      .map(unquote)
      .filter(item => item.length > 0)
  return unquote(value)
}

/**
 * The YAML subset SKILL.md, Claude Code agents and commands use: `key: scalar`, `key: [a, b]`, `key:` followed by
 * `- item` lines, and `key: |` / `key: >` blocks. Anything else is ignored rather than rejected, so an unusual header
 * never hides the body under it.
 */
const parseFrontmatter = (text: string): ParsedFrontmatter => {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (match === null) return { fields: {}, body: normalized }
  const fields: Record<string, FrontmatterValue> = {}
  let listKey: string | undefined
  let blockKey: string | undefined
  let block: Array<string> = []
  const closeBlock = () => {
    if (blockKey !== undefined) fields[blockKey] = block.join('\n').trim()
    blockKey = undefined
    block = []
  }
  for (const line of (match[1] ?? '').split('\n')) {
    if (blockKey !== undefined) {
      if (line.startsWith(' ') || line.trim() === '') {
        block.push(line.trim())
        continue
      }
      closeBlock()
    }
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item !== null && listKey !== undefined) {
      const current = fields[listKey]
      fields[listKey] = [...(Array.isArray(current) ? current : []), unquote(item[1] ?? '')]
      continue
    }
    const entry = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    listKey = undefined
    if (entry === null) continue
    const key = entry[1] ?? ''
    const rest = (entry[2] ?? '').trim()
    if (rest === '') {
      listKey = key
      fields[key] = []
      continue
    }
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      blockKey = key
      continue
    }
    fields[key] = scalar(rest)
  }
  closeBlock()
  return { fields, body: normalized.slice(match[0].length) }
}

/** A field as text: a list joins with `, `, a missing or boolean field is `undefined`. */
const textField = (fields: Readonly<Record<string, FrontmatterValue>>, key: string): string | undefined => {
  const value = fields[key]
  if (typeof value === 'string') return value === '' ? undefined : value
  if (Array.isArray(value)) return value.length === 0 ? undefined : value.join(', ')
  return undefined
}

/** A field as a list: `a, b` and `[a, b]` and `- a` lines all give `['a', 'b']`. */
const listField = (fields: Readonly<Record<string, FrontmatterValue>>, key: string): ReadonlyArray<string> | undefined => {
  const value = fields[key]
  if (Array.isArray(value)) return value
  if (typeof value === 'string')
    return value
      .split(',')
      .map(each => each.trim())
      .filter(each => each !== '')
  return undefined
}

/** SKILL.md, agent and command front matter: parse once, then read fields as text or as a list. */
export class Frontmatter {
  static readonly parse = parseFrontmatter
  static readonly text = textField
  static readonly list = listField
}
