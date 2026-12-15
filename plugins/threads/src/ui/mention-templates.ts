/**
 * The templates a `MentionSource` draws with (`{title}`, `b:{id}`, `{updatedAt|ago}`), over one row of an answer: the
 * `@` list's rows and the chips of the references in a message fill the same way. `{target}` is the reference's own
 * target when the row has no `target` field.
 */
import type { Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

const isRecord = (value: Schema.Json | undefined): value is { readonly [key: string]: Schema.Json } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The value a dotted path names in an answer, or undefined when the answer has none there. */
const fieldOf = (value: Schema.Json | undefined, path: string): Schema.Json | undefined =>
  path.split('.').reduce<Schema.Json | undefined>((current, key) => (isRecord(current) ? current[key] : undefined), value)

const textOf = (value: Schema.Json | undefined): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')

/** `~/dev/notrecode`'s last two folders, as a row's muted caption names a project. */
const tail = (path: string) =>
  path
    .split('/')
    .filter(part => part !== '')
    .slice(-2)
    .join('/')

/** A path's last segment: `apps/web/README.md` → `README.md`, a folder `src/` → `src/`. */
const name = (path: string) => {
  const folder = path.endsWith('/')
  const trimmed = folder ? path.slice(0, -1) : path
  return `${trimmed.slice(trimmed.lastIndexOf('/') + 1)}${folder ? '/' : ''}`
}

/** `in-progress` → `In progress`: an id read as words. */
const words = (id: string) => {
  const spaced = id.replace(/[-_]+/gu, ' ').trim()
  return `${spaced.slice(0, 1).toUpperCase()}${spaced.slice(1)}`
}

/** A field's text in the format a template names after `|`. */
const formatted = (text: string, format: string | undefined) => {
  if (format === 'tail') return tail(text)
  if (format === 'name') return name(text)
  return format === 'words' ? words(text) : text
}

/** What one template reads its fields from: a row, the time `ago` counts from, and the reference's target. */
interface Over {
  readonly row: Schema.Json
  readonly now: number
  readonly target?: string
}

/** One template over one row, or `''` when a field it names is missing or empty. */
const fill = (template: string, over: Over): string => {
  let empty = false
  const filled = template.replace(/\{([A-Za-z0-9_.]+)(?:\|(ago|tail|words|name))?\}/gu, (_, path: string, format: string | undefined) => {
    const value = fieldOf(over.row, path) ?? (path === 'target' ? over.target : undefined)
    const text = format === 'ago' && typeof value === 'number' ? TextKit.age({ now: over.now, at: value, style: 'row' }) : textOf(value)
    if (text === '') empty = true
    return formatted(text, format)
  })
  return empty ? '' : filled
}

/** Every template that fills, in order. */
const filled = (templates: ReadonlyArray<string> | undefined, over: Over): ReadonlyArray<string> =>
  (templates ?? []).map(template => fill(template, over)).filter(text => text !== '')

/** The rows an answer holds at a dotted `list` path (the answer itself without one). */
const listAt = (answer: Schema.Json, list: string | undefined): ReadonlyArray<Schema.Json> => {
  const found = list === undefined ? answer : fieldOf(answer, list)
  return Array.isArray(found) ? found : []
}

/** How a source's templates read a row; a page command's queried palette rows (`PageCommand.rows`) read theirs alike. */
export class MentionTemplating {
  static readonly fieldOf = fieldOf
  static readonly textOf = textOf
  static readonly filled = filled
  static readonly listAt = listAt
}
