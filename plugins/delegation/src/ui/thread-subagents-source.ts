import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Option, Queue, Stream } from 'effect'
import { delegationThreadSubagents } from '../contracts.ts'

/**
 * The page's one source of a thread's subagents (`delegation.threadSubagents`), shared by every view of them: the thread
 * row's running lines in the thread list, the subagents banner above the composer and the Subagents card (owner
 * 2026-12-20: "can't we just re-use the same data from all these places?"). Each thread's last answer is kept for the
 * page's life, so a view that mounts again draws it at once; every answer any view reads reaches the others
 * (`changes`), so they never disagree; a read that fails keeps the last answer instead of drawing none.
 */

export type ThreadSubagentsAnswer = typeof delegationThreadSubagents.output.Type

/** The threads whose last answer this page keeps: the ones a person switches between. */
const keptThreads = 32

const kept = new Map<string, ThreadSubagentsAnswer>()
const listeners = new Map<string, Set<(answer: ThreadSubagentsAnswer) => void>>()

const publish = (threadId: string, answer: ThreadSubagentsAnswer) => {
  kept.delete(threadId)
  kept.set(threadId, answer)
  const oldest = kept.keys().next()
  if (kept.size > keptThreads && oldest.done !== true) kept.delete(oldest.value)
  for (const listener of listeners.get(threadId) ?? []) listener(answer)
}

export class ThreadSubagentsSource {
  /** The thread's last answer this page read, if any. */
  static readonly kept = (threadId: string): Option.Option<ThreadSubagentsAnswer> => Option.fromNullishOr(kept.get(threadId))

  /** Reads the thread's subagents and hands the answer to every view; a failed read answers the kept one when there is one. */
  static readonly read = (threadId: string) =>
    KernelClient.use(client => client.invoke(delegationThreadSubagents, { threadId })).pipe(
      Effect.tap(answer => Effect.sync(() => publish(threadId, answer))),
      Effect.catch(error =>
        Option.match(ThreadSubagentsSource.kept(threadId), {
          onNone: () => Effect.fail(error),
          onSome: Effect.succeed,
        }),
      ),
    )

  /** Every answer any view reads for the thread from now on. */
  static readonly changes = (threadId: string): Stream.Stream<ThreadSubagentsAnswer> =>
    Stream.callback<ThreadSubagentsAnswer>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (answer: ThreadSubagentsAnswer) => Queue.offerUnsafe(queue, answer)
          const known = listeners.get(threadId) ?? new Set()
          known.add(listener)
          listeners.set(threadId, known)
          return listener
        }),
        listener =>
          Effect.sync(() => {
            const known = listeners.get(threadId)
            known?.delete(listener)
            if (known?.size === 0) listeners.delete(threadId)
          }),
      ).pipe(Effect.andThen(Effect.never)),
    )

  /** Hands an answer to every view as a read would: what a test or another reader of the same operation already holds. */
  static readonly publish = (threadId: string, answer: ThreadSubagentsAnswer) => Effect.sync(() => publish(threadId, answer))
}
