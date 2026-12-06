import { Option, Schema } from 'effect'

/**
 * A work file in the repository (plans/work/work-hierarchy.md §3): front matter with `work: workstream | phase | plan`,
 * an `id`, the one `workstream` every phase and plan belongs to, a plan's optional `phases` (zero, one or many) and an
 * optional `audience`, then a body whose checklist lines are its items, each ending with ` ^<id>` (Obsidian's block-id
 * syntax). Any file may hold items: a checklist needs no plan. A file without `work:` in its front matter is not a work file.
 */

/** 8 characters of lower-case Crockford base32 (no i, l, o, u): short enough to type, long enough not to collide. */
export const WorkId = Schema.String.check(Schema.isPattern(/^[0-9a-hjkmnp-tv-z]{8}$/u, { message: 'a work id is 8 characters of Crockford base32' }))
export type WorkId = typeof WorkId.Type

const WorkKind = Schema.Literals(['workstream', 'phase', 'plan'])
type WorkKind = typeof WorkKind.Type

export const Audience = Schema.Literals(['user', 'internal'])
export type Audience = typeof Audience.Type

const FrontMatter = Schema.Struct({
  work: WorkKind,
  id: WorkId,
  workstream: Schema.optionalKey(WorkId),
  phases: Schema.optionalKey(Schema.Array(WorkId)),
  audience: Schema.optionalKey(Audience),
})

export interface WorkItem {
  /** Null until `work.ids` assigns one; an item without an id cannot be linked. */
  readonly id: WorkId | null
  readonly text: string
  readonly checked: boolean
  /** ` #user` / ` #internal` on the line; null inherits the file's audience. */
  readonly audience: Audience | null
  /** 1-based line in the file. */
  readonly line: number
}

export interface WorkFile {
  readonly path: string
  readonly kind: WorkKind
  readonly id: WorkId
  /** The workstream it belongs to: its own id for a workstream file. */
  readonly workstream: WorkId
  /** The phases a plan sits in; empty for a plan in none and for other kinds. */
  readonly phases: ReadonlyArray<WorkId>
  readonly audience: Audience | null
  readonly title: string
  readonly items: ReadonlyArray<WorkItem>
}

const decodeFrontMatter = Schema.decodeUnknownOption(FrontMatter)
const decodeId = Schema.decodeUnknownOption(WorkId)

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

const checklistLine = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/u

/** The line's trailing ` ^<id>` and ` #user` / ` #internal` marks, in either order; the rest is the item's text. */
const itemOf = (raw: string, line: number): WorkItem | undefined => {
  const match = checklistLine.exec(raw)
  if (match === null) return undefined
  const words = (match[2] ?? '').trim().split(/\s+/u)
  let id: WorkId | null = null
  let audience: Audience | null = null
  while (words.length > 1) {
    const last = words.at(-1) ?? ''
    const decodedId: Option.Option<WorkId> = last.startsWith('^') && id === null ? decodeId(last.slice(1)) : Option.none()
    if (Option.isSome(decodedId)) id = decodedId.value
    else if ((last === '#user' || last === '#internal') && audience === null) audience = last === '#user' ? 'user' : 'internal'
    else break
    words.pop()
  }
  return { id, text: words.join(' '), checked: match[1] !== ' ', audience, line }
}

/** The work file in `text`, or undefined when its front matter does not declare one (or declares it invalidly). */
const parse = (input: { readonly path: string; readonly text: string }): WorkFile | undefined => {
  const lines = input.text.split(/\r?\n/u)
  const front = frontMatterOf(lines)
  if (front === undefined) return undefined
  const decoded = decodeFrontMatter(front.fields)
  if (Option.isNone(decoded)) return undefined
  const meta = decoded.value
  const workstream = meta.work === 'workstream' ? meta.id : meta.workstream
  if (workstream === undefined) return undefined
  const body = lines.slice(front.bodyStart)
  const heading = body.find(line => /^#\s+/u.test(line))
  const items = body.flatMap((raw, index) => {
    const item = itemOf(raw, front.bodyStart + index + 1)
    return item === undefined ? [] : [item]
  })
  return {
    path: input.path,
    kind: meta.work,
    id: meta.id,
    workstream,
    phases: meta.work === 'plan' ? [...new Set(meta.phases ?? [])].sort() : [],
    audience: meta.audience ?? null,
    title: heading === undefined ? input.path : heading.replace(/^#\s+/u, '').trim(),
    items,
  }
}

export const WorkstreamMarkdown = { parse }
