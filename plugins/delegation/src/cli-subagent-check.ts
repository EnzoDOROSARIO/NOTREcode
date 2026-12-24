import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList } from '@notrecode/threads/contracts'
import { Effect } from 'effect'

/** How far back a thread's first check looks: as far as the longest transcript read of this plugin. */
const firstReach = 10_000
/** Threads remembered at once, so a server that runs for weeks keeps a bounded list. */
const remembered = 4096

/**
 * Whether a thread never started a CLI subagent, for the cost of its newest message. Most threads never do, and each
 * change of one read hundreds of messages back to learn it again (2026-12-24). A thread only grows at its end (one whose
 * messages were archived has them back before `messages.list` answers), so what was looked through once stays without a
 * marker: a check looks at the messages that came since. A failed read answers false, and the caller reads the
 * messages themselves.
 */
const make = () => {
  /** The last position looked at in each thread without a marker so far, or `started` once one was found. */
  const checked = new Map<string, number | 'started'>()
  const remember = (threadId: string, state: number | 'started') => {
    checked.delete(threadId)
    checked.set(threadId, state)
    if (checked.size <= remembered) return
    const oldest = checked.keys().next()
    if (!oldest.done) checked.delete(oldest.value)
  }

  const none = (threadId: string) =>
    Effect.gen(function* () {
      const known = checked.get(threadId)
      if (known === 'started') return false
      const kernel = yield* Kernel
      const newest = (yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 1 })).messages[0]?.seq ?? 0
      if (known === newest) return true
      const marked = { thread: threadId, extension: 'agent.subagent', limit: 1 } as const
      const found = yield* kernel.invoke(
        messagesList,
        known === undefined || known > newest ? { ...marked, order: 'desc', within: firstReach } : { ...marked, order: 'asc', cursor: known },
      )
      const started = found.messages.length > 0
      remember(threadId, started ? 'started' : newest)

      return !started
    }).pipe(Effect.orElseSucceed(() => false))

  return { none }
}

export class CliSubagentCheck {
  static readonly make = make
}
