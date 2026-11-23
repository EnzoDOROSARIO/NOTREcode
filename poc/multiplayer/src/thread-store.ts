import { Effect, PubSub } from 'effect'
import type { Message } from './messages.ts'

interface ThreadLog {
  readonly messages: Array<Message>
  readonly changes: PubSub.PubSub<Message>
}

export interface ThreadStore {
  readonly log: (thread: string) => Effect.Effect<ThreadLog>
  /** Assigns the next sequence number and publishes in one synchronous step, so subscribers see the log order. */
  readonly append: (message: Omit<Message, 'seq'>) => Effect.Effect<Message>
}

/** Single authoritative writer per thread: an in-memory ordered log. Lives outside plugins so a reload keeps the data. */
export const makeThreadStore: Effect.Effect<ThreadStore> = Effect.sync(() => {
  const threads = new Map<string, ThreadLog>()
  const log = (thread: string) =>
    Effect.suspend(() => {
      const existing = threads.get(thread)
      if (existing) return Effect.succeed(existing)
      return Effect.map(PubSub.unbounded<Message>(), changes => {
        const created = threads.get(thread) ?? { messages: [], changes }
        threads.set(thread, created)
        return created
      })
    })
  const append = (draft: Omit<Message, 'seq'>) =>
    Effect.flatMap(log(draft.thread), thread =>
      Effect.sync(() => {
        const message: Message = { ...draft, seq: thread.messages.length + 1 }
        thread.messages.push(message)
        PubSub.publishUnsafe(thread.changes, message)
        return message
      }),
    )
  return { log, append }
})
