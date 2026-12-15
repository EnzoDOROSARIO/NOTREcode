import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { threadsDiff, threadsFork, threadsTree } from '../src/contracts.ts'
import { LineageVisibility, threadsPlugin } from '../src/index.ts'
import { createThread, database, send } from './harness.ts'

/**
 * A private root with one shared focus, two private siblings and one shared child, plus a sentinel message in the private
 * root: everything a lineage read could leak, in one graph.
 */
const graph = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const root = yield* createThread(kernel, { title: 'Private root' })
    const focus = yield* kernel.invoke(threadsFork, { threadId: root.id })
    const first = yield* kernel.invoke(threadsFork, { threadId: root.id })
    const second = yield* kernel.invoke(threadsFork, { threadId: root.id })
    const child = yield* kernel.invoke(threadsFork, { threadId: focus.id })
    // After the forks, so the sentinel sits only in the private thread.
    yield* send(kernel, root.id, 'sentinel-private')

    return { root, focus, first, second, child }
  })

/** A caller that may read `focus` and `child` and nothing else: the in-process mark a host installs around a read. */
const denyAllBut = (visible: ReadonlyArray<string>) =>
  Effect.provideService(LineageVisibility, {
    visible: (thread: string) => Effect.succeed(visible.includes(thread)),
  })

const textsOf = (messages: ReadonlyArray<{ readonly parts: ReadonlyArray<{ readonly _tag: string; readonly text?: string }> }>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' && part.text !== undefined ? [part.text] : [])))

describe('threads lineage visibility', () => {
  it.live('a scoped graph never traverses or counts a denied branch', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const { root, focus, first, second, child } = yield* graph(kernel)
      const hidden = [first.id, second.id]
      const all = [root.id, focus.id, child.id, ...hidden]
      const scope = denyAllBut([focus.id, child.id])

      const capped = yield* kernel.invoke(threadsTree, { threadId: focus.id, limit: 2 }).pipe(scope)
      assert.strictEqual(capped.rootId, focus.id, 'a denied parent makes the focus the root')
      assert.strictEqual(capped.focusId, focus.id)
      assert.deepStrictEqual(
        capped.nodes.map(node => node.thread.id),
        [focus.id, child.id],
        'the visible child is walked, the private root and siblings are not',
      )
      assert.isFalse(capped.truncated, 'a branch that is denied is not truncation')
      assert.deepStrictEqual(
        capped.nodes.map(node => [node.depth, node.parent?.threadId ?? null]),
        [
          [0, null],
          [1, focus.id],
        ],
        'the visible edge keeps its parent; the denied one is not invented',
      )
      const body = JSON.stringify(capped)
      for (const id of [root.id, ...hidden]) assert.isFalse(body.includes(id), `${id} never reaches a scoped result`)

      const tight = yield* kernel.invoke(threadsTree, { threadId: focus.id, limit: 1 }).pipe(scope)
      assert.deepStrictEqual(
        tight.nodes.map(node => node.thread.id),
        [focus.id],
      )
      assert.isTrue(tight.truncated, 'a visible node cut by the limit still sets truncated')

      const fromChild = yield* kernel.invoke(threadsTree, { threadId: child.id }).pipe(scope)
      assert.strictEqual(fromChild.rootId, focus.id)
      assert.deepStrictEqual(
        fromChild.nodes.map(node => node.thread.id),
        [focus.id, child.id],
      )
      assert.deepStrictEqual(
        fromChild.nodes.map(node => [node.thread.id, node.thread.forkedFrom?.threadId ?? null]),
        [
          [focus.id, null],
          [child.id, focus.id],
        ],
        'a hidden fork source reads null; a visible one is kept',
      )

      const deniedFocus = yield* Effect.flip(kernel.invoke(threadsTree, { threadId: root.id }).pipe(scope))
      assert.strictEqual(deniedFocus._tag, 'ThreadNotFound')
      if (deniedFocus._tag !== 'ThreadNotFound') return yield* Effect.die(deniedFocus)
      assert.strictEqual(deniedFocus.thread, root.id)

      // No scope: the local caller sees the whole graph, denied ids included.
      const local = yield* kernel.invoke(threadsTree, { threadId: child.id })
      assert.strictEqual(local.rootId, root.id)
      assert.deepStrictEqual(new Set(local.nodes.map(node => node.thread.id)), new Set(all))
    }).pipe(Effect.provide(database)),
  )

  it.live('a scoped diff refuses both sides before reading either history', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const { root, focus, first, child } = yield* graph(kernel)
      const scope = denyAllBut([focus.id, child.id])

      // The implicit parent is denied, so it reads exactly like a thread with no parent at all.
      const implicit = yield* Effect.flip(kernel.invoke(threadsDiff, { threadId: focus.id }).pipe(scope))
      assert.strictEqual(implicit._tag, 'ThreadHasNoParent')
      if (implicit._tag !== 'ThreadHasNoParent') return yield* Effect.die(implicit)
      assert.strictEqual(implicit.thread, focus.id)
      assert.isFalse(JSON.stringify(implicit).includes(root.id), 'the refused hint never names the hidden parent')

      const explicit = yield* Effect.flip(kernel.invoke(threadsDiff, { threadId: focus.id, otherThreadId: root.id }).pipe(scope))
      assert.strictEqual(explicit._tag, 'ThreadNotFound')
      if (explicit._tag !== 'ThreadNotFound') return yield* Effect.die(explicit)
      assert.strictEqual(explicit.thread, root.id)

      const sibling = yield* Effect.flip(kernel.invoke(threadsDiff, { threadId: child.id, otherThreadId: first.id }).pipe(scope))
      assert.strictEqual(sibling._tag, 'ThreadNotFound')

      // Two authorized branches still compare: the relation comes from the visible chains only.
      const related = yield* kernel.invoke(threadsDiff, { threadId: child.id, otherThreadId: focus.id }).pipe(scope)
      assert.strictEqual(related.relation, 'ancestor')
      assert.strictEqual(related.common, 0)
      assert.deepStrictEqual([related.left.thread.id, related.right.thread.id], [child.id, focus.id])

      // Without the scope the same call reaches the private root, sentinel included.
      const local = yield* kernel.invoke(threadsDiff, { threadId: focus.id })
      assert.strictEqual(local.relation, 'ancestor')
      assert.strictEqual(local.right.thread.id, root.id)
      assert.deepStrictEqual(textsOf(local.right.messages), ['sentinel-private'])
    }).pipe(Effect.provide(database)),
  )
})
