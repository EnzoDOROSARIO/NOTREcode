import { Result, Schema } from 'effect'

/**
 * A work file in the repository (plans/work/work-hierarchy.md §3): front matter with `work: workstream | phase | plan`,
 * an `id`, the one `workstream` every phase and plan belongs to, a plan's optional `phases` (zero, one or many) and an
 * optional `audience`, then a body whose checklist lines are its items, each ending with ` ^<id>` (Obsidian's block-id
 * syntax). Any file may hold items: a checklist needs no plan. A file without `work:` in its front matter is not a work
 * file; one with `work:` decodes through `FrontMatter` and `ChecklistLine` or is reported malformed, never guessed.
 */

/** 8 characters of lower-case Crockford base32 (no i, l, o, u): short enough to type, long enough not to collide. */
export const WorkId = Schema.String.check(Schema.isPattern(/^[0-9a-hjkmnp-tv-z]{8}$/u, { message: 'a work id is 8 characters of Crockford base32' }))
export type WorkId = typeof WorkId.Type

export const WorkKind = Schema.Literals(['workstream', 'phase', 'plan'])
type WorkKind = typeof WorkKind.Type

export const Audience = Schema.Literals(['user', 'internal'])
export type Audience = typeof Audience.Type

const Phases = Schema.Array(WorkId).check(Schema.isMaxLength(20))

/** Each kind's own keys: only a plan names phases, and only a workstream names no workstream. Unknown keys are refused. */
const FrontMatter = Schema.Union([
  Schema.Struct({ work: Schema.Literal('workstream'), id: WorkId, audience: Schema.optionalKey(Audience) }),
  Schema.Struct({ work: Schema.Literal('phase'), id: WorkId, workstream: WorkId, audience: Schema.optionalKey(Audience) }),
  Schema.Struct({ work: Schema.Literal('plan'), id: WorkId, workstream: WorkId, phases: Schema.optionalKey(Phases), audience: Schema.optionalKey(Audience) }),
])

/** One checklist line once its marks are split off: the text, the box, at most one ` ^id` and one ` #user`/` #internal`. */
const ChecklistLine = Schema.Struct({
  text: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(500)),
  checked: Schema.Boolean,
  ids: Schema.Array(WorkId).check(Schema.isMaxLength(1, { message: 'a checklist line carries at most one ^id' })),
  audiences: Schema.Array(Audience).check(Schema.isMaxLength(1, { message: 'a checklist line carries at most one #user or #internal' })),
})

export const WorkItem = Schema.Struct({
  /** Null until `workstream.ids` assigns one; an item without an id cannot be linked. */
  id: Schema.NullOr(WorkId),
  text: Schema.String,
  checked: Schema.Boolean,
  /** ` #user` / ` #internal` on the line; null inherits the file's audience. */
  audience: Schema.NullOr(Audience),
  /** 1-based line in the file. */
  line: Schema.Int,
})
export type WorkItem = typeof WorkItem.Type

export const WorkFile = Schema.Struct({
  path: Schema.String,
  kind: WorkKind,
  id: WorkId,
  /** The workstream it belongs to: its own id for a workstream file. */
  workstream: WorkId,
  /** The phases a plan sits in, sorted; empty for a plan in none and for other kinds. */
  phases: Schema.Array(WorkId),
  audience: Schema.NullOr(Audience),
  title: Schema.String,
  items: Schema.Array(WorkItem),
})
export type WorkFile = typeof WorkFile.Type

interface MarkdownIssue {
  readonly line: number
  readonly message: string
}

type MarkdownRead =
  | { readonly _tag: 'NotWork' }
  | { readonly _tag: 'Work'; readonly file: WorkFile }
  | { readonly _tag: 'Malformed'; readonly path: string; readonly issues: ReadonlyArray<MarkdownIssue> }

const decodeOptions = { onExcessProperty: 'error', errors: 'all' } as const
const decodeFrontMatter = Schema.decodeUnknownResult(FrontMatter)
const decodeLine = Schema.decodeUnknownResult(ChecklistLine)

/** `phases: [a, b]`, `phases: a, b` or `phases: a`. */
const listOf = (value: string): ReadonlyArray<string> =>
  value
    .replace(/^\[|\]$/gu, '')
    .split(/[\s,]+/u)
    .filter(each => each.length > 0)

const frontMatterOf = (
  lines: ReadonlyArray<string>,
): { readonly fields: Record<string, string | ReadonlyArray<string>>; readonly bodyStart: number } | undefined => {
  if (lines[0]?.trim() !== '---') return undefined
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end === -1) return undefined
  const fields: Record<string, string | ReadonlyArray<string>> = {}
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*?)\s*(?:#.*)?$/u.exec(line)
    const key = match?.[1]
    const value = match?.[2] ?? ''
    if (key !== undefined) fields[key] = key === 'phases' ? listOf(value) : value
  }
  return { fields, bodyStart: end + 1 }
}

const checklistMark = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/u

/** The line's trailing ` ^…` and ` #user` / ` #internal` marks, in any order; the rest is the item's text. */
const lineOf = (raw: string, line: number): Result.Result<WorkItem, MarkdownIssue> | undefined => {
  const match = checklistMark.exec(raw)
  if (match === null) return undefined
  const words = (match[2] ?? '').trim().split(/\s+/u)
  const ids: Array<string> = []
  const audiences: Array<string> = []
  while (words.length > 1) {
    const last = words.at(-1) ?? ''
    if (last.startsWith('^')) ids.unshift(last.slice(1))
    else if (last === '#user' || last === '#internal') audiences.unshift(last.slice(1))
    else break
    words.pop()
  }
  const decoded = decodeLine({ text: words.join(' '), checked: match[1] !== ' ', ids, audiences }, decodeOptions)
  if (Result.isFailure(decoded)) return Result.fail({ line, message: decoded.failure.message })
  return Result.succeed({
    id: decoded.success.ids[0] ?? null,
    text: decoded.success.text,
    checked: decoded.success.checked,
    audience: decoded.success.audiences[0] ?? null,
    line,
  })
}

const read = (input: { readonly path: string; readonly text: string }): MarkdownRead => {
  const lines = input.text.split(/\r?\n/u)
  const front = frontMatterOf(lines)
  if (front === undefined || !('work' in front.fields)) return { _tag: 'NotWork' }
  const decoded = decodeFrontMatter(front.fields, decodeOptions)
  if (Result.isFailure(decoded)) return { _tag: 'Malformed', path: input.path, issues: [{ line: 1, message: decoded.failure.message }] }
  const meta = decoded.success
  const body = lines.slice(front.bodyStart)
  const issues: Array<MarkdownIssue> = []
  const items: Array<WorkItem> = []
  body.forEach((raw, index) => {
    const item = lineOf(raw, front.bodyStart + index + 1)
    if (item === undefined) return
    if (Result.isFailure(item)) issues.push(item.failure)
    else items.push(item.success)
  })
  if (issues.length > 0) return { _tag: 'Malformed', path: input.path, issues }
  const heading = body.find(line => /^#\s+/u.test(line))
  return {
    _tag: 'Work',
    file: {
      path: input.path,
      kind: meta.work,
      id: meta.id,
      workstream: meta.work === 'workstream' ? meta.id : meta.workstream,
      phases: meta.work === 'plan' ? [...new Set(meta.phases ?? [])].sort() : [],
      audience: meta.audience ?? null,
      title: heading === undefined ? input.path : heading.replace(/^#\s+/u, '').trim(),
      items,
    },
  }
}

/** The work file in `text`, or undefined when it is not one or is malformed (`read` says which). */
const parse = (input: { readonly path: string; readonly text: string }): WorkFile | undefined => {
  const result = read(input)
  return result._tag === 'Work' ? result.file : undefined
}

export const WorkstreamMarkdown = { read, parse }
