/* oxlint-disable antislop/no-export-bag -- the one finder seam: the island and the tests share the lanes, the ranges, the query parser and the search. */
/**
 * The ⌘K finder's search, pure (the mockup's `finder`): branches by name and thread title, revisions by jj change id,
 * commit id, title and description, and files by path, narrowed by a lane, a time-range chip and `after:` / `since:` /
 * `before:` / `until:` in the query. Results are ranked by how urgent their branch is, then by recency.
 */

export const finderLanes = ['all', 'branch', 'revision', 'file'] as const
export type FinderLane = (typeof finderLanes)[number]

export const finderRanges = [
  { id: 'any', label: 'Any time', hours: Infinity },
  { id: '24h', label: '24h', hours: 24 },
  { id: '7d', label: '7 days', hours: 168 },
  { id: '30d', label: '30 days', hours: 720 },
] as const
export type FinderRange = (typeof finderRanges)[number]['id']

export interface FinderBranch {
  readonly id: string
  readonly name: string
  readonly threadTitle: string | null
  /** Lower is more urgent. */
  readonly rank: number
  readonly at: number
}

export interface FinderRevision {
  readonly branch: string
  readonly changeId: string
  readonly commitId: string
  readonly title: string
  readonly description: string
  readonly at: number
  readonly files: ReadonlyArray<string>
}

export type FinderHit =
  | { readonly _tag: 'Branch'; readonly branch: string; readonly at: number }
  | { readonly _tag: 'Revision'; readonly branch: string; readonly changeId: string; readonly at: number; readonly inDescription: boolean }
  | { readonly _tag: 'File'; readonly branch: string; readonly changeId: string; readonly path: string; readonly at: number }

export interface FinderGroup {
  readonly lane: Exclude<FinderLane, 'all'>
  readonly hits: ReadonlyArray<FinderHit>
  /** Every match, before the cap. */
  readonly total: number
}

const hour = 3_600_000

/** `3d`, `12h`, `2w`, `today`, `yesterday`, `now` or a date, as a moment (epoch ms); `undefined` for anything else. */
export const momentOf = (value: string, now: number): number | undefined => {
  const relative = /^(\d+)([mhdw])$/.exec(value)
  if (relative !== null) return now - Number(relative[1]) * { m: hour / 60, h: hour, d: 24 * hour, w: 168 * hour }[relative[2] ?? 'h']!
  if (value === 'now') return now
  const day = new Date(now)
  day.setHours(0, 0, 0, 0)
  if (value === 'today') return day.getTime()
  if (value === 'yesterday') return day.getTime() - 24 * hour
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

export interface FinderQuery {
  readonly text: string
  /** The window, in epoch ms: `from` inclusive, `to` inclusive. */
  readonly from: number
  readonly to: number
  /** The `after:`/`before:` tokens the query holds, shown instead of the chips. */
  readonly inline: ReadonlyArray<string>
}

export const parseQuery = (raw: string, range: FinderRange, now: number): FinderQuery => {
  const hours = finderRanges.find(each => each.id === range)?.hours ?? Infinity
  let from = hours === Infinity ? -Infinity : now - hours * hour
  let to = Infinity
  const inline: Array<string> = []
  const text = raw
    .replace(/\b(after|since|before|until):(\S+)/g, (token: string, key: string, value: string) => {
      const at = momentOf(value, now)
      if (at === undefined) return ''
      inline.push(token)
      // A bare date names a whole day: `before:2026-12-10` keeps that day out, `after:` keeps it in.
      if (key === 'before' || key === 'until') to = Math.min(to, at)
      else from = Math.max(from, at)
      return ''
    })
    .trim()
    .toLowerCase()
  return { text, from, to, inline }
}

const includes = (value: string | null, text: string) => value !== null && value.toLowerCase().includes(text)

export const search = (input: {
  readonly query: FinderQuery
  readonly lane: FinderLane
  readonly branches: ReadonlyArray<FinderBranch>
  readonly revisions: ReadonlyArray<FinderRevision>
}): ReadonlyArray<FinderGroup> => {
  const { text, from, to } = input.query
  const inRange = (at: number) => at >= from && at <= to
  const wants = (lane: FinderLane) => input.lane === 'all' || input.lane === lane
  const rankOf = new Map(input.branches.map(branch => [branch.id, branch.rank]))
  const branchHits: Array<FinderHit> = wants('branch')
    ? input.branches
        .filter(branch => inRange(branch.at) && (text === '' || includes(branch.name, text) || includes(branch.threadTitle, text)))
        .map(branch => ({ _tag: 'Branch', branch: branch.id, at: branch.at }))
    : []
  const revisionHits: Array<FinderHit> = []
  const fileHits: Array<FinderHit> = []
  if (text !== '')
    for (const revision of input.revisions) {
      if (!inRange(revision.at)) continue
      if (
        wants('revision') &&
        (revision.changeId.startsWith(text) || revision.commitId.startsWith(text) || includes(revision.title, text) || includes(revision.description, text))
      )
        revisionHits.push({
          _tag: 'Revision',
          branch: revision.branch,
          changeId: revision.changeId,
          at: revision.at,
          inDescription: !includes(revision.title, text) && includes(revision.description, text),
        })
      if (wants('file'))
        for (const path of revision.files)
          if (includes(path, text)) fileHits.push({ _tag: 'File', branch: revision.branch, changeId: revision.changeId, path, at: revision.at })
    }
  const cap = input.lane === 'all' ? 5 : 40
  const ranked = (hits: Array<FinderHit>) => hits.toSorted((a, b) => (rankOf.get(a.branch) ?? 9) - (rankOf.get(b.branch) ?? 9) || b.at - a.at)
  const groups: ReadonlyArray<FinderGroup> = [
    { lane: 'branch', hits: ranked(branchHits), total: branchHits.length },
    { lane: 'revision', hits: ranked(revisionHits), total: revisionHits.length },
    { lane: 'file', hits: ranked(fileHits), total: fileHits.length },
  ]
  return groups.filter(group => group.total > 0).map(group => ({ ...group, hits: group.hits.slice(0, cap) }))
}
