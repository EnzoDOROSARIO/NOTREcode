import { type WorkFile, type WorkId, WorkstreamMarkdown } from './markdown.ts'
import { WorkstreamTrailers } from './trailers.ts'

/**
 * The rules every work file and every revision naming items must pass (owner follow-up 2026-12-07): one pure function,
 * so `node --run plans:check`, the `workstream.check` operation and the lander report the same issues in the same order.
 */

type CheckRule = 'malformed' | 'duplicate-id' | 'dangling-workstream' | 'dangling-phase' | 'phase-in-another-workstream' | 'unknown-id'

interface CheckIssue {
  readonly rule: CheckRule
  /** The file, or `revision <commit>` for a description. */
  readonly path: string
  readonly line: number
  readonly message: string
}

const compare = (left: CheckIssue, right: CheckIssue) => {
  if (left.path !== right.path) return left.path < right.path ? -1 : 1
  if (left.line !== right.line) return left.line - right.line
  if (left.rule !== right.rule) return left.rule < right.rule ? -1 : 1
  return left.message < right.message ? -1 : left.message > right.message ? 1 : 0
}

const run = (input: {
  readonly files: ReadonlyArray<{ readonly path: string; readonly text: string }>
  readonly revisions?: ReadonlyArray<{ readonly commit: string; readonly description: string }>
}): ReadonlyArray<CheckIssue> => {
  const issues: Array<CheckIssue> = []
  const files: Array<WorkFile> = []
  for (const each of input.files) {
    const read = WorkstreamMarkdown.read(each)
    if (read._tag === 'Work') files.push(read.file)
    if (read._tag === 'Malformed')
      for (const issue of read.issues) issues.push({ rule: 'malformed', path: read.path, line: issue.line, message: issue.message })
  }
  const byId = new Map<WorkId, WorkFile>()
  const seen = new Map<WorkId, Array<{ readonly path: string; readonly line: number }>>()
  const note = (id: WorkId, at: { readonly path: string; readonly line: number }) => seen.set(id, [...(seen.get(id) ?? []), at])
  for (const file of files) {
    byId.set(file.id, file)
    note(file.id, { path: file.path, line: 1 })
    for (const item of file.items) if (item.id !== null) note(item.id, { path: file.path, line: item.line })
  }
  for (const [id, places] of seen)
    if (places.length > 1)
      for (const place of places)
        issues.push({ rule: 'duplicate-id', ...place, message: `${id} is used ${String(places.length)} times; give each node and item its own id` })
  for (const file of files) {
    if (file.kind !== 'workstream' && byId.get(file.workstream)?.kind !== 'workstream')
      issues.push({ rule: 'dangling-workstream', path: file.path, line: 1, message: `workstream ${file.workstream} names no workstream file` })
    for (const phase of file.phases) {
      const target = byId.get(phase)
      if (target?.kind !== 'phase') issues.push({ rule: 'dangling-phase', path: file.path, line: 1, message: `phase ${phase} names no phase file` })
      else if (target.workstream !== file.workstream)
        issues.push({
          rule: 'phase-in-another-workstream',
          path: file.path,
          line: 1,
          message: `phase ${phase} belongs to workstream ${target.workstream}, not ${file.workstream}`,
        })
    }
  }
  for (const revision of input.revisions ?? []) {
    const links = WorkstreamTrailers.parse(revision.description)
    for (const id of [...new Set([...links.items, ...links.done, ...links.reverts])].sort())
      if (!seen.has(id))
        issues.push({ rule: 'unknown-id', path: `revision ${revision.commit}`, line: 1, message: `${id} is named by a trailer but no work file holds it` })
  }
  return issues.sort(compare)
}

export const WorkstreamCheck = { run }
