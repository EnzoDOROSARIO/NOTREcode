import type { Column, ColumnCategory, Item, Link, LinkRelation, LinkType, Priority, ReadinessReason } from './contracts.ts'

const priorityRank = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } satisfies Readonly<Record<Priority, number>>

/** Highest priority first, then most recently updated. */
const byPriority = (left: Item, right: Item) => priorityRank[left.priority] - priorityRank[right.priority] || right.updatedAt - left.updatedAt

/** One "waits on" edge: a parent waits on its child, an item on what it depends on and on what blocks it. */
type WaitEdge = { readonly waiter: string; readonly awaited: string; readonly via: 'child' | 'link' }

/**
 * What one edge is read from: the id, the parent and the links, which is all `waitEdges` looks at. A screen that answers
 * with a subset of an item reads the same edges the board does, instead of rebuilding them from a second copy of the rule.
 */
export type WaitNode = Pick<Item, 'id' | 'parent' | 'links'>

/** Every dependency edge, read in one pass: parent → child, `depends-on` links on the item, `blocks` links on others. */
export const waitEdges = (items: ReadonlyArray<WaitNode>): ReadonlyArray<WaitEdge> => {
  const edges: Array<WaitEdge> = []
  for (const item of items) {
    if (item.parent !== null) edges.push({ waiter: item.parent, awaited: item.id, via: 'child' })
    for (const link of item.links) {
      if (link.type !== 'item') continue
      if (link.relation === 'depends-on') edges.push({ waiter: item.id, awaited: link.target, via: 'link' })
      if (link.relation === 'blocks') edges.push({ waiter: link.target, awaited: item.id, via: 'link' })
    }
  }
  return edges
}

const makeBoard = (columns: ReadonlyArray<Column>) => {
  const categoryOf = (status: string): ColumnCategory | undefined => columns.find(column => column.id === status)?.category
  /** The first column of a category; the settings Schema guarantees todo, doing, review and done exist. */
  const columnFor = (category: ColumnCategory): string => columns.find(column => column.category === category)?.id ?? columns[0]?.id ?? category
  const isClosed = (item: Item) => {
    const category = categoryOf(item.status)
    return category === 'done' || category === 'dropped'
  }

  /** The items by id, each item's blockers, and each item's children (a parent with an open child is not ready). */
  const index = (items: ReadonlyArray<Item>): BoardIndex => {
    const byId = new Map(items.map(item => [item.id, item]))
    const blockers = new Map<string, Set<string>>()
    const children = new Map<string, Array<string>>()
    for (const edge of waitEdges(items)) {
      if (edge.via === 'child') {
        children.set(edge.waiter, [...(children.get(edge.waiter) ?? []), edge.awaited])
        continue
      }
      blockers.set(edge.waiter, (blockers.get(edge.waiter) ?? new Set()).add(edge.awaited))
    }
    return { byId, blockers, children }
  }

  /** Why an item is not ready, in a stable order: closed or in progress first, then claims, blockers and open children. */
  const readiness = (item: Item, at: BoardIndex, now: number): ReadonlyArray<ReadinessReason> => {
    const category = categoryOf(item.status)
    if (isClosed(item)) return [{ _tag: 'Closed', status: item.status }]
    if (category === 'doing' || category === 'review') return [{ _tag: 'InProgress', status: item.status }]
    const reasons: Array<ReadinessReason> = []
    if (item.claim !== null && item.claim.until > now) reasons.push({ _tag: 'Claimed', holder: item.claim.holder, until: item.claim.until })
    for (const blocker of [...(at.blockers.get(item.id) ?? [])].toSorted()) {
      const found = at.byId.get(blocker)
      if (found !== undefined && categoryOf(found.status) !== 'done') reasons.push({ _tag: 'BlockedBy', item: found.id, status: found.status })
    }
    const open = (at.children.get(item.id) ?? []).filter(id => {
      const child = at.byId.get(id)
      return child !== undefined && !isClosed(child)
    })
    if (open.length > 0) reasons.push({ _tag: 'OpenChildren', items: open })
    return reasons
  }

  /** Open, unclaimed, every blocker done and every child closed (GC1 "a bead with an open blocker is invisible"). */
  const isReady = (item: Item, at: BoardIndex, now: number) => readiness(item, at, now).length === 0

  return { columns, categoryOf, columnFor, isClosed, index, readiness, isReady }
}
export type BoardShape = ReturnType<typeof makeBoard>

/** What `makeBoard().index` builds: the items by id, each item's blockers, and each item's children. */
type BoardIndex = {
  readonly byId: ReadonlyMap<string, Item>
  readonly blockers: ReadonlyMap<string, ReadonlySet<string>>
  readonly children: ReadonlyMap<string, ReadonlyArray<string>>
}

/**
 * A dependency loop: the items on the path from the repeated id, ending on it again (`['aaaa', 'bbbb', 'aaaa']`). A
 * depends-on, blocks or parent edge may make one; storing it would leave every item on it waiting forever.
 */
const dependencyCycle = (items: ReadonlyArray<Item>): ReadonlyArray<string> | undefined => {
  const edges = new Map<string, Array<string>>()
  for (const edge of waitEdges(items)) edges.set(edge.waiter, [...(edges.get(edge.waiter) ?? []), edge.awaited])
  const neighbors = (id: string) => (edges.get(id) ?? []).toSorted()
  const white = 0
  const grey = 1
  const black = 2
  const color = new Map<string, number>()
  const ids = [...new Set([...items.map(item => item.id), ...edges.keys()])].toSorted()
  for (const root of ids) {
    if (color.get(root) !== undefined) continue
    const path: Array<string> = [root]
    const stack: Array<{ id: string; cursor: number }> = [{ id: root, cursor: 0 }]
    color.set(root, grey)
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (frame === undefined) break
      const next = neighbors(frame.id)[frame.cursor]
      if (next === undefined) {
        color.set(frame.id, black)
        stack.pop()
        path.pop()
        continue
      }
      frame.cursor += 1
      const seen = color.get(next) ?? white
      if (seen === grey) return [...path.slice(path.indexOf(next)), next]
      if (seen === black) continue
      color.set(next, grey)
      path.push(next)
      stack.push({ id: next, cursor: 0 })
    }
  }
  return undefined
}

const hasLink = (item: Item, type: LinkType, target: string) => item.links.some(link => link.type === type && link.target === target)

/** What the board notes by itself when a message or a body names something; every other relation is stated by a caller. */
const isNoticed = (relation: LinkRelation) => relation === 'discussed-in' || relation === 'related'

/**
 * One link per target. A stated relation takes the place of a noticed one: a start's prompt names its item, so the
 * mention can be noted before the start links the same thread as its attempt. Any other second link changes nothing.
 */
const withLink = (item: Item, link: { readonly type: LinkType; readonly target: string; readonly relation: LinkRelation; readonly at: number }): Item => {
  const present = item.links.find(each => each.type === link.type && each.target === link.target)
  if (present === undefined) return { ...item, links: [...item.links, link satisfies Link] }
  if (!isNoticed(present.relation) || isNoticed(link.relation)) return item
  return { ...item, links: [...item.links.filter(each => each !== present), link satisfies Link] }
}

const withoutLink = (item: Item, type: LinkType, target: string): Item => ({
  ...item,
  links: item.links.filter(link => !(link.type === type && link.target === target)),
})

/** `{{name}}` placeholders; unknown names render empty so a template typo never leaks braces into a prompt. */
const renderTemplate = (template: string, values: Readonly<Record<string, string>>) =>
  template.replace(/\{\{\s*([a-z]+)\s*\}\}/gu, (_whole, name: string) => values[name] ?? '').trim()

/** WORKFLOW.md (Symphony SY1): optional `---` front matter, then the prompt template. The front matter is not read yet. */
const workflowPrompt = (text: string): string => {
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  return end === -1 ? text.trim() : text.slice(text.indexOf('\n', end + 1) + 1).trim()
}

export class BoardRules {
  static readonly byPriority = byPriority
  static readonly make = makeBoard
  static readonly cycle = dependencyCycle
  static readonly hasLink = hasLink
  static readonly withLink = withLink
  static readonly withoutLink = withoutLink
  static readonly renderTemplate = renderTemplate
  static readonly workflowPrompt = workflowPrompt
}
