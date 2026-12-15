/* oxlint-disable antislop/no-export-bag -- the one keyboard-navigation seam: the canvas moves, the island describes and the tests check each move by name. */
import type { Branch } from './contracts.ts'
import { stateRank } from './contracts.ts'
import type { Point } from './layout.ts'

/**
 * Moving through the map without a pointer, pure: spatial arrows pick the nearest tip that way on screen (so they follow
 * the orientation), Alt+arrows walk the stack (parent, child, siblings), and N visits what waits on the person, the one
 * holding up the most work first.
 */

/** The nearest tip in `direction` from `from`, weighing distance across the direction heavier than along it. */
export const spatialNext = (input: { readonly from: string; readonly direction: Point; readonly tips: ReadonlyMap<string, Point> }): string | undefined => {
  const origin = input.tips.get(input.from)
  if (origin === undefined) return undefined
  let best: string | undefined
  let bestScore = Infinity
  for (const [id, tip] of input.tips) {
    if (id === input.from) continue
    const v: Point = [tip[0] - origin[0], tip[1] - origin[1]]
    const along = v[0] * input.direction[0] + v[1] * input.direction[1]
    if (along <= 2) continue
    const across = Math.abs(v[0] * input.direction[1] - v[1] * input.direction[0])
    const score = along + across * 2.5
    if (score < bestScore || (score === bestScore && best !== undefined && id < best)) {
      bestScore = score
      best = id
    }
  }
  return best
}

export type StackMove = 'parent' | 'child' | 'previous' | 'next'

/** Up to the parent, down to the newest child, or across to the sibling before or after, by fork time. */
export const stackNext = (branches: ReadonlyArray<Branch>, from: string, move: StackMove): string | undefined => {
  const branch = branches.find(each => each.id === from)
  if (branch === undefined) return undefined
  if (move === 'parent') return branch.parent ?? undefined
  if (move === 'child') return branches.filter(each => each.parent === from).toSorted((a, b) => b.tipAt - a.tipAt || a.id.localeCompare(b.id))[0]?.id
  const siblings = branches.filter(each => each.parent === branch.parent).toSorted((a, b) => a.forkAt - b.forkAt || a.id.localeCompare(b.id))
  const index = siblings.findIndex(each => each.id === from)
  return siblings[move === 'previous' ? index - 1 : index + 1]?.id
}

/** Every branch stacked above this one, at any depth. */
const descendants = (branches: ReadonlyArray<Branch>, id: string): ReadonlyArray<Branch> => {
  const out: Array<Branch> = []
  const visit = (parent: string) => {
    for (const child of branches.filter(each => each.parent === parent)) {
      out.push(child)
      visit(child.id)
    }
  }
  visit(id)
  return out
}

/** The branch, the stack under it and every branch stacked above it: what lights up when one is picked. */
export const lineage = (branches: ReadonlyArray<Branch>, id: string): ReadonlySet<string> => {
  const byId = new Map(branches.map(branch => [branch.id, branch]))
  const out = new Set([id, ...descendants(branches, id).map(branch => branch.id)])
  for (let parent = byId.get(id)?.parent ?? null; parent !== null && !out.has(parent); parent = byId.get(parent)?.parent ?? null) out.add(parent)
  return out
}

const isWaiting = (branch: Branch) => branch.state === 'question' || branch.state === 'conflict'

/**
 * What waits on the person, most costly first: a branch holding up more stacked work and waiting longer goes first, so
 * N then Shift+N walk the queue the way the work is blocked.
 */
const waitingOrder = (branches: ReadonlyArray<Branch>, now: number): ReadonlyArray<string> =>
  branches
    .filter(isWaiting)
    .map(branch => ({ branch, cost: (1 + descendants(branches, branch.id).length) * (1 + (now - branch.tipAt) / 3_600_000) }))
    .toSorted((a, b) => b.cost - a.cost || stateRank(a.branch.state) - stateRank(b.branch.state) || a.branch.id.localeCompare(b.branch.id))
    .map(each => each.branch.id)

export const nextWaiting = (input: {
  readonly branches: ReadonlyArray<Branch>
  readonly now: number
  readonly current: string
  readonly backward: boolean
}): string | undefined => {
  const order = waitingOrder(input.branches, input.now)
  if (order.length === 0) return undefined
  const index = order.indexOf(input.current)
  if (index === -1) return input.backward ? order.at(-1) : order[0]
  return order[(index + (input.backward ? -1 : 1) + order.length) % order.length]
}

const ago = (ms: number): string => {
  const hours = ms / 3_600_000
  if (hours < 1 / 60) return 'now'
  if (hours < 1) return `${Math.round(hours * 60)}m`
  if (hours < 24) return `${Math.round(hours)}h`
  return `${Math.round(hours / 24)}d`
}

export const stateLabels = {
  question: 'waiting on you',
  conflict: 'conflicted',
  landing: 'landing',
  working: 'working',
  idle: 'idle',
  landed: 'landed',
} as const satisfies Record<Branch['state'], string>

/** How long ago, in the map's short form: `now`, `12m`, `3h`, `4d`. */
export const shortAge = (at: number, now: number): string => ago(Math.max(0, now - at))

/** What a screen reader hears for a branch: name, state, what it holds up, its revisions, age, stack and question. */
export const describeBranch = (branches: ReadonlyArray<Branch>, branch: Branch, now: number): string => {
  const parent = branches.find(each => each.id === branch.parent)
  const above = branches.filter(each => each.parent === branch.id).length
  const held = descendants(branches, branch.id).length
  return [
    `${branch.name}, ${stateLabels[branch.state]}`,
    held > 0 && isWaiting(branch) ? `, holding up ${held} stacked branch${held > 1 ? 'es' : ''}` : '',
    `, ${branch.revisions.length} revision${branch.revisions.length === 1 ? '' : 's'} not on main, ${shortAge(branch.tipAt, now)} ago`,
    parent === undefined ? '' : `, stacked on ${parent.name}`,
    above > 0 ? `, ${above} stacked on it` : '',
    branch.question === null ? '' : `. Question: ${branch.question}`,
  ].join('')
}
