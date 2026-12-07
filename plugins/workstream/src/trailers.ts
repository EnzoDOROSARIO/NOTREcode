import { Option, Schema } from 'effect'
import { WorkId } from './markdown.ts'

/**
 * The links a landed revision's description carries (plans/work/work-hierarchy.md WH7, WH8, WH11): `Work-Item: <id>`
 * advances an item, `Work-Done: <id>` finishes it, `Work-Revert: <id>` cancels the earlier links to one item,
 * `Work-Projection: ticks` marks the lander's tick revision, and Git's or jj's own "This reverts commit <hash>" line
 * cancels every link of that revision. A squash concatenates descriptions, so a key may repeat: each id counts once.
 * `Changelog: <sentence>` (several allowed) or `Changelog: none` is the revision's changelog decision, made at landing
 * (WH29).
 */

/** What a revision decided for the changelog: its user-facing sentences, an explicit none, or nothing at all. */
export type ChangelogDecision = { readonly _tag: 'Lines'; readonly lines: ReadonlyArray<string> } | { readonly _tag: 'None' } | { readonly _tag: 'Missing' }

export interface RevisionLinks {
  readonly items: ReadonlyArray<WorkId>
  readonly done: ReadonlyArray<WorkId>
  readonly reverts: ReadonlyArray<WorkId>
  /** The commit this revision reverts as a whole, or null. */
  readonly revertsCommit: string | null
  readonly projection: boolean
  readonly changelog: ChangelogDecision
}

const decodeId = Schema.decodeUnknownOption(WorkId)

const trailer = /^(Work-Item|Work-Done|Work-Revert|Work-Projection):\s*(\S+)\s*$/u
const changelogLine = /^Changelog:\s*(.*?)\s*$/u
const revertLine = /^This reverts commit ([0-9a-f]{7,64})\b/u

const parse = (description: string): RevisionLinks => {
  const items = new Set<WorkId>()
  const done = new Set<WorkId>()
  const reverts = new Set<WorkId>()
  let revertsCommit: string | null = null
  let projection = false
  const sentences = new Set<string>()
  let none = false
  for (const line of description.split(/\r?\n/u)) {
    const decided = changelogLine.exec(line.trim())?.[1]
    if (decided !== undefined && decided.toLowerCase() === 'none') none = true
    else if (decided !== undefined && decided.length > 0) sentences.add(decided)
    const revert = revertLine.exec(line.trim())
    if (revert !== null) revertsCommit ??= revert[1] ?? null
    const match = trailer.exec(line.trim())
    if (match === null) continue
    if (match[1] === 'Work-Projection') {
      projection = true
      continue
    }
    const id = decodeId(match[2])
    if (Option.isNone(id)) continue
    if (match[1] === 'Work-Item') items.add(id.value)
    else if (match[1] === 'Work-Done') done.add(id.value)
    else reverts.add(id.value)
  }
  const sorted = (ids: Set<WorkId>) => [...ids].sort()
  const changelog: ChangelogDecision = sentences.size > 0 ? { _tag: 'Lines', lines: [...sentences] } : none ? { _tag: 'None' } : { _tag: 'Missing' }
  return { items: sorted(items), done: sorted(done), reverts: sorted(reverts), revertsCommit, projection, changelog }
}

export const WorkstreamTrailers = { parse }
