import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { type Message, messagesList, type ThreadModel, threadsTree } from './contracts.ts'
import { ModelChanges, type ModelRef, type RecordedModelChange } from './model-changes.ts'

/** A model history is a bounded read: at most this many pages of 500 messages. */
const pages = 20

/**
 * Reads through the kernel, not the store: a shared thread's resource id is answered by the installation hosting it
 * (federation's `messages.list`), so a remote thread reports the model it runs on there.
 */
const messagesOf = (thread: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const all: Array<Message> = []
    let cursor: number | undefined
    for (let page = 0; page < pages; page++) {
      const read = yield* kernel.invoke(messagesList, cursor === undefined ? { thread, limit: 500 } : { thread, limit: 500, cursor })
      all.push(...read.messages)
      if (read.next === null) break
      cursor = read.next
    }

    return all
  })

/** The parent edge, when the thread has one this installation records; a remote thread has none here. */
const parentOf = (thread: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const tree = yield* kernel.invoke(threadsTree, { threadId: thread }).pipe(Effect.option)

    if (tree._tag === 'None') return null
    return tree.value.nodes.find(node => node.thread.id === thread)?.parent ?? null
  })

/** What the parent ran on when the child's first change was recorded. */
const modelAt = (changes: ReadonlyArray<RecordedModelChange>, at: number): ModelRef | null =>
  changes.filter(change => change.at <= at).at(-1)?.to ?? changes.at(0)?.to ?? null

const report = (input: { readonly thread: string }) =>
  Effect.gen(function* () {
    const changes = ModelChanges.changesOf(yield* messagesOf(input.thread))
    const current = changes.at(-1)?.to ?? null
    const edge = yield* parentOf(input.thread)
    const first = changes.at(0)
    const parentModel =
      edge === null
        ? null
        : modelAt(ModelChanges.changesOf(yield* messagesOf(edge.threadId).pipe(Effect.orElseSucceed(() => []))), first?.at ?? Number.POSITIVE_INFINITY)

    const origin: ThreadModel['origin'] =
      edge === null || first === undefined || parentModel === null ? 'own' : parentModel.model === first.to.model ? 'inherited' : 'overridden'
    return {
      thread: input.thread,
      current,
      changes,
      parent: edge === null ? null : { threadId: edge.threadId, kind: edge.kind, model: parentModel },
      origin,
    } satisfies ThreadModel
  })

export const ThreadModels = { report } as const
