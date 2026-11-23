import { Option, Schema } from 'effect'
import { Glob } from './glob.ts'

type YamlValue = string | boolean | Array<string>

const unquote = (raw: string): string => {
  const value = raw.trim()
  if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) return value.slice(1, -1)
  return value
}

const scalar = (raw: string): YamlValue => {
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
 * The YAML subset instruction files use: `key: scalar`, `key: [a, b]`, and `key:` followed by `- item` lines. Anything
 * else is ignored rather than rejected, so an unusual header never hides the instructions under it.
 */
const parseYamlSubset = (text: string): Record<string, YamlValue> => {
  const result: Record<string, YamlValue> = {}
  let listKey: string | undefined
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line)
    if (item !== null && listKey !== undefined) {
      const current = result[listKey]
      result[listKey] = [...(Array.isArray(current) ? current : []), unquote(item[1] ?? '')]
      continue
    }
    const entry = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    listKey = undefined
    if (entry === null) continue
    const key = entry[1] ?? ''
    const rest = entry[2] ?? ''
    if (rest.trim() === '') {
      listKey = key
      result[key] = []
      continue
    }
    result[key] = scalar(rest)
  }
  return result
}

const Patterns = Schema.Union([Schema.String, Schema.Array(Schema.String)])

const RawFrontmatter = Schema.Struct({
  applyTo: Schema.optionalKey(Patterns),
  /** Claude Code's name for the same filter. */
  paths: Schema.optionalKey(Patterns),
  alwaysApply: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(Schema.String),
})

export interface Frontmatter {
  readonly applyTo: ReadonlyArray<string>
  readonly alwaysApply: boolean
  readonly description?: string
}

export interface ParsedDocument {
  readonly frontmatter: Frontmatter
  readonly body: string
  /** Set when a header was present but did not decode; the body still loads, unfiltered. */
  readonly frontmatterProblem?: string
}

const toPatterns = (value: string | ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  value === undefined ? [] : typeof value === 'string' ? Glob.splitPatterns(value) : value.flatMap(Glob.splitPatterns)

const noFrontmatter: Frontmatter = { applyTo: [], alwaysApply: false }

export const parseDocument = (text: string): ParsedDocument => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (match === null) return { frontmatter: noFrontmatter, body: text }
  const body = text.slice(match[0].length)
  const decoded = Schema.decodeUnknownOption(RawFrontmatter)(parseYamlSubset((match[1] ?? '').replace(/\r/g, '')))
  if (Option.isNone(decoded))
    return { frontmatter: noFrontmatter, body, frontmatterProblem: 'applyTo/paths must be a string or a list of strings and alwaysApply a boolean' }
  const raw = decoded.value
  const frontmatter: Frontmatter = {
    applyTo: [...toPatterns(raw.applyTo), ...toPatterns(raw.paths)],
    alwaysApply: raw.alwaysApply ?? false,
  }
  return { frontmatter: raw.description === undefined ? frontmatter : { ...frontmatter, description: raw.description }, body }
}
