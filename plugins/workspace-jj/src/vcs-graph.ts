/**
 * The revision graph layout of the History panel: the trunk bookmark's first-parent line stays straight in lane 0,
 * every other head opens a branch in its own lane whose revisions form one contiguous block down to its fork point, and
 * a parent outside the listed revisions ends in a stub. Computed on the server so the view only draws the lanes.
 *
 * Provenance: ported from dshfiles `plugins/@dshfiles/jj-integration/src/revision-graph-layout.ts` (the owner's own
 * repository, MIT like this one, at 2c99d3fefa3c), whose ideas came from studying the jj-view VS Code extension
 * (Apache-2.0; no code copied from it). Changes here: the hide-immutable filter and the lanes of filler rows are
 * dropped, since the panel lists every revision it read and has no filler rows; the rows answer `VcsGraphRow`.
 */
import type { VcsGraphLink, VcsGraphRow } from './vcs-contracts.ts'

/** A revision as the layout reads it. A revision carrying `main`, `master` or `trunk` heads the straight lane-0 trunk. */
export interface GraphRevision {
  readonly commitId: string
  /** Parent commit ids, first parent first. */
  readonly parents: ReadonlyArray<string>
  /** Local bookmark or branch names. */
  readonly bookmarks: ReadonlyArray<string>
}

/** Side branches cycle through this many hues (`graph-1`…`graph-6`); color 0 is the trunk. */
const branchColors = 6

const trunkBookmarks = new Set(['main', 'master', 'trunk'])

/** A branch: one head and its first-parent chain down to the revision another branch already owns. */
interface Branch {
  readonly revisions: Array<string>
  readonly recency: number
  readonly nested: Array<Branch>
  parent: Branch | undefined
  fork: string | undefined
  /** The newest head among this branch and the branches nested on it. */
  groupRecency: number
}

/**
 * A vertical run in one lane, in half-row bands (row r spans bands 2r and 2r + 1, its node sits between them): a branch,
 * the trunk, or a connector carrying a link past rows it must not touch.
 */
interface LaneRun {
  start: number
  end: number
  lane: number
  color: number
  readonly minLane: number
}

/** A turn from one run into another in the lower half of a row. */
interface LaneTurn {
  readonly band: number
  readonly from: LaneRun
  readonly to: LaneRun
}

const byGroupRecency = (left: Branch, right: Branch): number => left.groupRecency - right.groupRecency

/**
 * Topological order with each branch as one contiguous block: under each trunk revision come the branches forking from
 * it, newest head first, and a branch forking from another side branch sits directly above that branch. A merge that
 * cannot keep this falls back to the nearest valid order.
 */
const orderBranches = (input: {
  readonly revisions: ReadonlyArray<GraphRevision>
  readonly firstParent: (commitId: string) => string | undefined
  readonly listedParents: (commitId: string) => ReadonlyArray<string>
  readonly children: ReadonlyMap<string, ReadonlyArray<string>>
}) => {
  const owner = new Map<string, Branch>()
  const branches: Array<Branch> = []
  const claim = (head: string, recency: number, throughForks: boolean): Branch => {
    const branch: Branch = { revisions: [], recency, nested: [], parent: undefined, fork: undefined, groupRecency: recency }
    let current: string | undefined = head
    while (current !== undefined && !owner.has(current)) {
      owner.set(current, branch)
      branch.revisions.push(current)
      current = input.firstParent(current)
      // A side branch stops above a revision several children share, so that revision opens its own line which every
      // child joins, instead of one child owning it and the others running parallel lanes around it.
      if (!throughForks && current !== undefined && (input.children.get(current) ?? []).length > 1) break
    }
    branch.fork = current
    branches.push(branch)
    return branch
  }

  const trunkHead = input.revisions.find(revision => revision.bookmarks.some(name => trunkBookmarks.has(name)))
  const trunk = trunkHead === undefined ? undefined : claim(trunkHead.commitId, Number.POSITIVE_INFINITY, true)
  if (trunk !== undefined) trunk.fork = undefined

  // The log lists the newest revisions first. Walking it backwards lets the older head keep a shared ancestor, so a
  // workspace started on another workspace's revision nests on that workspace, not the reverse.
  const oldestFirst = [...input.revisions.entries()].reverse()
  while (owner.size < input.revisions.length) {
    let claimed = false
    for (const [index, revision] of oldestFirst) {
      if (owner.has(revision.commitId)) continue
      if (!(input.children.get(revision.commitId) ?? []).every(child => owner.has(child))) continue
      claim(revision.commitId, index, false)
      claimed = true
    }
    if (!claimed) {
      const index = input.revisions.findIndex(revision => !owner.has(revision.commitId))
      const revision = input.revisions[index]
      if (revision !== undefined) claim(revision.commitId, index, false)
    }
  }

  for (const branch of branches) {
    if (branch === trunk || branch.fork === undefined) continue
    branch.parent = owner.get(branch.fork)
    branch.parent?.nested.push(branch)
  }
  const groupRecency = (branch: Branch): number => {
    branch.groupRecency = Math.min(branch.recency, ...branch.nested.map(groupRecency))
    return branch.groupRecency
  }
  for (const branch of branches) if (branch.parent === undefined) groupRecency(branch)

  const members = (branch: Branch): Array<string> => [...branch.revisions, ...branch.nested.flatMap(members)]
  /** Newest group first, except that a group holding a merge goes above the group holding its other parent. */
  const siblingOrder = (groups: ReadonlyArray<Branch>): Array<Branch> => {
    const memberSets = new Map(groups.map(group => [group, new Set(members(group))]))
    const feeds = (child: Branch, parent: Branch): boolean =>
      [...(memberSets.get(child) ?? [])].some(commitId => input.listedParents(commitId).some(id => memberSets.get(parent)?.has(id)))
    const remaining = [...groups].sort(byGroupRecency)
    const sorted: Array<Branch> = []
    while (remaining.length > 0) {
      const index = Math.max(
        0,
        remaining.findIndex(group => !remaining.some(other => other !== group && feeds(other, group))),
      )
      sorted.push(...remaining.splice(index, 1))
    }
    return sorted
  }

  const order: Array<string> = []
  const emitGroup = (branch: Branch): void => {
    for (const nested of siblingOrder(branch.nested)) emitGroup(nested)
    order.push(...branch.revisions)
  }
  if (trunk !== undefined) {
    const forkingAt = new Map<string, Array<Branch>>()
    for (const nested of trunk.nested) forkingAt.set(nested.fork ?? '', [...(forkingAt.get(nested.fork ?? '') ?? []), nested])
    for (const commitId of trunk.revisions) {
      for (const nested of siblingOrder(forkingAt.get(commitId) ?? [])) emitGroup(nested)
      order.push(commitId)
    }
  }
  for (const branch of siblingOrder(branches.filter(candidate => candidate !== trunk && candidate.parent === undefined))) emitGroup(branch)

  const position = new Map(order.map((commitId, index) => [commitId, index]))
  const valid = order.every(commitId => input.listedParents(commitId).every(parent => (position.get(parent) ?? 0) > (position.get(commitId) ?? 0)))
  if (valid) return { order, owner, trunk, branches }

  // Kahn's algorithm, always taking the ready revision that comes first in the preferred order.
  const waitingChildren = new Map(order.map(commitId => [commitId, (input.children.get(commitId) ?? []).length]))
  const repaired: Array<string> = []
  const ready = new Set(order.filter(commitId => waitingChildren.get(commitId) === 0))
  while (ready.size > 0) {
    const next = [...ready].reduce((best, commitId) => ((position.get(commitId) ?? 0) < (position.get(best) ?? 0) ? commitId : best))
    ready.delete(next)
    repaired.push(next)
    for (const parent of input.listedParents(next)) {
      const remaining = (waitingChildren.get(parent) ?? 1) - 1
      waitingChildren.set(parent, remaining)
      if (remaining === 0) ready.add(parent)
    }
  }
  return { order: repaired.length === order.length ? repaired : order, owner, trunk, branches }
}

/** True when one of `rows` (ascending) lies strictly between two row indexes. */
const rowBetween = (rows: ReadonlyArray<number>, childRow: number, parentRow: number): boolean => {
  const low = childRow + 1
  let left = 0
  let right = rows.length
  while (left < right) {
    const middle = (left + right) >> 1
    if ((rows[middle] ?? 0) < low) left = middle + 1
    else right = middle
  }
  const candidate = rows[left]
  return candidate !== undefined && candidate < parentRow
}

/** One laid-out row: the revision it draws and its lanes. */
export interface GraphRow {
  readonly commitId: string
  readonly graph: VcsGraphRow
}

/**
 * Lays the revisions out as graph rows, in display order (which can differ from the log's: each branch becomes one
 * contiguous block). Lanes are taken leftmost-first among those whose run and turns cross no other lane, and are reused
 * only once a branch has ended. A parent outside `revisions` ends in a stub.
 */
export const layoutGraph = (revisions: ReadonlyArray<GraphRevision>): ReadonlyArray<GraphRow> => {
  const listed = new Set(revisions.map(revision => revision.commitId))
  const parentsOf = new Map(revisions.map(revision => [revision.commitId, [...new Set(revision.parents)]]))
  const listedParents = (commitId: string): Array<string> => (parentsOf.get(commitId) ?? []).filter(parent => listed.has(parent))
  const firstParent = (commitId: string): string | undefined => {
    const first = parentsOf.get(commitId)?.[0]
    return first !== undefined && listed.has(first) ? first : undefined
  }
  const children = new Map<string, Array<string>>()
  for (const revision of revisions) {
    for (const parent of new Set(listedParents(revision.commitId))) children.set(parent, [...(children.get(parent) ?? []), revision.commitId])
  }

  const { order, owner, trunk, branches } = orderBranches({ revisions, firstParent, listedParents, children })
  const row = new Map(order.map((commitId, index) => [commitId, index]))
  const rowOf = (commitId: string): number => row.get(commitId) ?? 0
  const sideLaneFloor = trunk === undefined ? 0 : 1

  const runs = new Map<Branch, LaneRun>()
  /** Each branch's rows, ascending, for the crossing test below. */
  const branchRows = new Map<Branch, ReadonlyArray<number>>()
  for (const branch of branches) {
    const rows = branch.revisions.map(rowOf)
    branchRows.set(
      branch,
      [...rows].sort((left, right) => left - right),
    )
    const sideFloor = branch.parent === undefined || branch.parent === trunk ? sideLaneFloor : -1
    const minLane = branch === trunk ? 0 : sideFloor
    runs.set(branch, { start: 2 * Math.min(...rows), end: 2 * Math.max(...rows), lane: branch === trunk ? 0 : -1, color: 0, minLane })
  }
  const runOf = (commitId: string): LaneRun | undefined => {
    const branch = owner.get(commitId)
    return branch === undefined ? undefined : runs.get(branch)
  }
  const connectors: Array<{ readonly run: LaneRun; readonly source: LaneRun }> = []
  const turns: Array<LaneTurn> = []
  /** Where each outgoing link of a revision goes: its own run, another run, or a stub. */
  const links = new Map<string, ReadonlyArray<LaneRun | 'stub'>>()

  for (const commitId of order) {
    const run = runOf(commitId)
    if (run === undefined) continue
    const childRow = rowOf(commitId)
    const branch = owner.get(commitId)
    const isLast = branch?.revisions.at(-1) === commitId
    links.set(
      commitId,
      (parentsOf.get(commitId) ?? []).map((parent, parentIndex): LaneRun | 'stub' => {
        const parentRun = runOf(parent)
        if (!listed.has(parent) || parentRun === undefined) return 'stub'
        const parentRow = rowOf(parent)
        const parentBranch = owner.get(parent)
        const parentRows = parentBranch === undefined ? undefined : branchRows.get(parentBranch)
        // The parent's branch crossing this link means a lane change: a binary search over its rows, not a scan of the
        // whole branch, which made a long linear trunk quadratic.
        const blocked = parentRows !== undefined && rowBetween(parentRows, childRow, parentRow)
        if (!blocked) {
          if (parentRun === run) return run
          parentRun.start = Math.min(parentRun.start, 2 * childRow + 1)
          run.end = Math.max(run.end, 2 * childRow + 1)
          turns.push({ band: 2 * childRow + 1, from: run, to: parentRun })
          return parentRun
        }
        const lastBand = 2 * (parentRow - 1) + 1
        if (parentIndex === 0 && isLast && parentRun !== run) {
          run.end = Math.max(run.end, lastBand)
          turns.push({ band: lastBand, from: run, to: parentRun })
          return run
        }
        const connector: LaneRun = { start: 2 * childRow + 1, end: lastBand, lane: -1, color: 0, minLane: sideLaneFloor }
        connectors.push({ run: connector, source: run })
        run.end = Math.max(run.end, 2 * childRow + 1)
        turns.push({ band: 2 * childRow + 1, from: run, to: connector }, { band: lastBand, from: connector, to: parentRun })
        return connector
      }),
    )
  }

  const trunkRun = trunk === undefined ? undefined : runs.get(trunk)
  const allocated: Array<LaneRun> = trunkRun === undefined ? [] : [trunkRun]
  const overlaps = (left: LaneRun, right: LaneRun): boolean => left.start <= right.end && right.start <= left.end
  const laneOf = (run: LaneRun, candidate: LaneRun, lane: number): number => (run === candidate ? lane : run.lane)
  const turnsCross = (left: { from: number; to: number }, right: { from: number; to: number }): boolean => (left.from - right.from) * (left.to - right.to) < 0
  const fits = (candidate: LaneRun, lane: number): boolean => {
    if (allocated.some(run => run.lane === lane && overlaps(run, candidate))) return false
    for (const turn of turns) {
      const from = laneOf(turn.from, candidate, lane)
      const to = laneOf(turn.to, candidate, lane)
      if (from < 0 || to < 0) continue
      const involved = turn.from === candidate || turn.to === candidate
      const low = Math.min(from, to)
      const high = Math.max(from, to)
      if (!involved) {
        if (candidate.start <= turn.band && turn.band <= candidate.end && lane > low && lane < high) return false
        continue
      }
      const between = allocated.some(
        run => run !== turn.from && run !== turn.to && run.lane > low && run.lane < high && run.start <= turn.band && turn.band <= run.end,
      )
      if (between) return false
      const crossing = turns.some(other => {
        if (other === turn || other.band !== turn.band) return false
        const otherFrom = laneOf(other.from, candidate, lane)
        const otherTo = laneOf(other.to, candidate, lane)
        return otherFrom >= 0 && otherTo >= 0 && turnsCross({ from, to }, { from: otherFrom, to: otherTo })
      })
      if (crossing) return false
    }
    return true
  }
  const allocate = (run: LaneRun, minLane: number): void => {
    const widest = allocated.reduce((maximum, other) => Math.max(maximum, other.lane), minLane) + 2
    let lane = minLane
    while (lane <= widest && !fits(run, lane)) lane += 1
    if (lane > widest) {
      // No crossing-free lane exists for this merge; keep the runs apart at least.
      lane = minLane
      while (allocated.some(other => other.lane === lane && overlaps(other, run))) lane += 1
    }
    run.lane = lane
    allocated.push(run)
  }

  let colorIndex = 0
  const visit = (branch: Branch): void => {
    const run = runs.get(branch)
    if (run !== undefined && branch !== trunk) {
      const parentRun = branch.parent === undefined ? undefined : runs.get(branch.parent)
      // The branch whose turn opens its parent's line continues that line straight instead of curving into it.
      const opensParentLine =
        parentRun !== undefined &&
        run.end === parentRun.start &&
        turns.some(turn => turn.from === run && turn.to === parentRun && turn.band === run.end) &&
        !allocated.some(other => other !== parentRun && other.lane === parentRun.lane && overlaps(other, run))
      if (opensParentLine) {
        run.lane = parentRun.lane
        allocated.push(run)
      } else allocate(run, run.minLane >= 0 ? run.minLane : Math.max(sideLaneFloor, (parentRun?.lane ?? -1) + 1))
      let color = 1 + (colorIndex % branchColors)
      if (color === parentRun?.color) color = 1 + (color % branchColors)
      run.color = color
      colorIndex += 1
    }
    // The sibling whose run ends first sits nearest its parent, so no sibling turns across another's lane.
    const runEnd = (child: Branch): number => runs.get(child)?.end ?? 0
    for (const child of [...branch.nested].sort((left, right) => runEnd(left) - runEnd(right))) visit(child)
  }
  if (trunk !== undefined) visit(trunk)
  for (const branch of branches.filter(candidate => candidate !== trunk && candidate.parent === undefined).sort(byGroupRecency)) visit(branch)
  for (const connector of connectors) {
    connector.run.color = connector.source.color
    allocate(connector.run, connector.run.minLane)
  }

  const runsByRow = order.map((): Array<LaneRun> => [])
  for (const run of allocated) {
    for (let index = Math.floor(run.start / 2); index <= Math.floor(run.end / 2) && index < order.length; index += 1) runsByRow[index]?.push(run)
  }
  const turnsByBand = new Map<number, Array<LaneTurn>>()
  for (const turn of turns) turnsByBand.set(turn.band, [...(turnsByBand.get(turn.band) ?? []), turn])

  return order.map((commitId, index): GraphRow => {
    const own = runOf(commitId)
    const lane = own?.lane ?? 0
    const color = own?.color ?? 0
    const top = 2 * index
    const incoming: Array<VcsGraphLink> = own !== undefined && own.start < top ? [{ from: lane, to: lane, color, terminal: false }] : []
    const passing = (runsByRow[index] ?? []).flatMap((run): Array<VcsGraphLink> => {
      if (run === own || run.start > top || run.end < top) return []
      const turn = turnsByBand.get(top + 1)?.find(candidate => candidate.from === run)
      return [{ from: run.lane, to: turn?.to.lane ?? run.lane, color: run.color, terminal: false }]
    })
    const outgoing = (links.get(commitId) ?? []).map((target): VcsGraphLink =>
      target === 'stub' ? { from: lane, to: lane, color, terminal: true } : { from: lane, to: target.lane, color, terminal: false },
    )
    const lanes = [lane, ...passing.flatMap(link => [link.from, link.to]), ...outgoing.map(link => link.to)]
    return { commitId, graph: { lane, color, laneCount: Math.max(...lanes) + 1, incoming, passing, outgoing } }
  })
}
