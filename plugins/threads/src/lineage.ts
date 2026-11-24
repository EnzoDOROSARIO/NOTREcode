import { Effect } from 'effect'
import {
  type Message,
  type ThreadDiff,
  ThreadHasNoParent,
  ThreadLinkCycle,
  type ThreadParent,
  type ThreadRelation,
  type ThreadTree,
  type ThreadTreeNode,
  type ThreadsStorageFailure,
} from './contracts.ts'
import type { LinkedThread, ThreadsStore } from './store.ts'

/** A chain longer than this is a cycle written by hand or a bug; the walk stops instead of looping. */
const maxDepth = 1_000
const defaultTreeLimit = 200
const defaultDiffLimit = 50

/**
 * The parent edge `threads.tree` draws for a thread: a recorded link wins (delegation, handoff), then the import source
 * when it exists here, then the fork source when it exists here. An import keeps its source's `forkedFrom`, so the
 * import source must come first or a copy would hang under its source's parent.
 */
const parentOf = (store: ThreadsStore, linked: LinkedThread) =>
  Effect.gen(function* () {
    if (linked.link !== null) return { threadId: linked.link.parentId, kind: linked.link.kind, seq: linked.link.seq } satisfies ThreadParent
    const imported = linked.thread.importedFrom
    if (imported !== null && (yield* store.linkedThread(imported.threadId)) !== undefined)
      return { threadId: imported.threadId, kind: 'import', seq: null } satisfies ThreadParent
    const forked = linked.thread.forkedFrom
    if (forked !== null && (yield* store.linkedThread(forked.threadId)) !== undefined)
      return { threadId: forked.threadId, kind: 'fork', seq: forked.seq } satisfies ThreadParent
    return null
  })

/** The thread and its ancestors, nearest first, ending at the root. */
const ancestry = (store: ThreadsStore, threadId: string) =>
  Effect.gen(function* () {
    const first = yield* store.linkedThread(threadId)
    if (first === undefined) return yield* store.getThread(threadId).pipe(Effect.as([]))
    const chain: Array<{ readonly linked: LinkedThread; readonly parent: ThreadParent | null }> = []
    const seen = new Set<string>()
    let current: LinkedThread | undefined = first
    while (current !== undefined && !seen.has(current.thread.id) && chain.length < maxDepth) {
      seen.add(current.thread.id)
      const parent: ThreadParent | null = yield* parentOf(store, current)
      chain.push({ linked: current, parent })
      current = parent === null ? undefined : yield* store.linkedThread(parent.threadId)
    }
    return chain
  })

const tree = (store: ThreadsStore, input: { readonly threadId: string; readonly limit?: number | undefined }) =>
  Effect.gen(function* () {
    const limit = input.limit ?? defaultTreeLimit
    const chain = yield* ancestry(store, input.threadId)
    const root = chain.at(-1)
    if (root === undefined) return yield* store.getThread(input.threadId).pipe(Effect.andThen(Effect.die('ancestry of an existing thread is empty')))
    const nodes: Array<Omit<ThreadTreeNode, 'messages' | 'lastSeq'>> = []
    const seen = new Set<string>()
    let truncated = false
    // Depth-first, pre-order, siblings oldest first: a node always follows its parent.
    const visit = (linked: LinkedThread, parent: ThreadParent | null, depth: number): Effect.Effect<void, ThreadsStorageFailure> =>
      Effect.gen(function* () {
        if (seen.has(linked.thread.id)) return
        if (nodes.length >= limit) {
          truncated = true
          return
        }
        seen.add(linked.thread.id)
        nodes.push({ thread: linked.thread, parent, depth })
        if (depth >= maxDepth) return
        const candidates = yield* store.childCandidates(linked.thread.id)
        for (const candidate of candidates) {
          const edge = yield* parentOf(store, candidate)
          if (edge?.threadId === linked.thread.id) yield* visit(candidate, edge, depth + 1)
        }
      })
    yield* visit(root.linked, null, 0)
    const counts = yield* store.messageCounts(nodes.map(node => node.thread.id))
    const result: ThreadTree = {
      rootId: root.linked.thread.id,
      focusId: input.threadId,
      nodes: nodes.map(node => ({ ...node, messages: counts.get(node.thread.id)?.messages ?? 0, lastSeq: counts.get(node.thread.id)?.lastSeq ?? 0 })),
      truncated,
    }
    return result
  })

/** Same author and same parts: a fork copies both, so the copied prefix compares equal even though ids differ. */
const sameMessage = (left: Message, right: Message) => left.author.id === right.author.id && JSON.stringify(left.parts) === JSON.stringify(right.parts)

const commonPrefix = (left: ReadonlyArray<Message>, right: ReadonlyArray<Message>) => {
  let index = 0
  while (index < left.length && index < right.length) {
    const a = left[index]
    const b = right[index]
    if (a === undefined || b === undefined || !sameMessage(a, b)) break
    index += 1
  }
  return index
}

const relationOf = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): ThreadRelation => {
  const [leftId] = left
  const [rightId] = right
  if (leftId === rightId) return 'same'
  if (rightId !== undefined && left.includes(rightId)) return 'ancestor'
  if (leftId !== undefined && right.includes(leftId)) return 'descendant'
  return left.at(-1) === right.at(-1) ? 'related' : 'unrelated'
}

const diff = (store: ThreadsStore, input: { readonly threadId: string; readonly otherThreadId?: string | undefined; readonly limit?: number | undefined }) =>
  Effect.gen(function* () {
    const limit = input.limit ?? defaultDiffLimit
    const leftChain = yield* ancestry(store, input.threadId)
    const otherId = input.otherThreadId ?? leftChain[0]?.parent?.threadId
    if (otherId === undefined)
      return yield* new ThreadHasNoParent({
        thread: input.threadId,
        hint: 'this thread is a root: pass otherThreadId, or pick a branch from `threads.tree`',
      })
    const rightChain = yield* ancestry(store, otherId)
    const [leftThread, rightThread] = [leftChain[0]?.linked.thread, rightChain[0]?.linked.thread]
    if (leftThread === undefined || rightThread === undefined) return yield* Effect.die('ancestry of an existing thread is empty')
    const read = (thread: string) => store.listMessages({ thread, cursor: undefined, order: 'asc', limit: -1 })
    const [left, right] = yield* Effect.all([read(leftThread.id), read(rightThread.id)])
    const common = commonPrefix(left, right)
    const side = (thread: typeof leftThread, messages: ReadonlyArray<Message>) => ({
      thread,
      messages: messages.slice(common, common + limit),
      after: messages.length - common,
    })
    const result: ThreadDiff = {
      left: side(leftThread, left),
      right: side(rightThread, right),
      relation: relationOf(
        leftChain.map(entry => entry.linked.thread.id),
        rightChain.map(entry => entry.linked.thread.id),
      ),
      common,
      commonSeq: common === 0 ? 0 : (left[common - 1]?.seq ?? 0),
    }
    return result
  })

/** Linking `thread` under `parent` must not make it its own ancestor. */
const refuseCycle = (store: ThreadsStore, input: { readonly thread: string; readonly parent: string }) =>
  Effect.gen(function* () {
    const chain = yield* ancestry(store, input.parent)
    if (chain.some(entry => entry.linked.thread.id === input.thread))
      return yield* new ThreadLinkCycle({
        thread: input.thread,
        parent: input.parent,
        hint: 'a thread cannot hang under itself or its own descendant; link it to a thread outside its subtree',
      })
  })

/** Lineage reads over the store: the tree a thread belongs to, and the diff of two branches after their fork point. */
export class ThreadLineage {
  static readonly parentOf = parentOf
  static readonly tree = tree
  static readonly diff = diff
  static readonly refuseCycle = refuseCycle
}
