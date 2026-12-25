import type { Leftover, LeftoverPlan, ThreadPlan } from './contracts.ts'

/** What the last look at one thread found, and when: only ever shown, never what a removal acts on. */
interface Look {
  readonly at: number
  readonly items: ReadonlyArray<Leftover & { readonly plan: LeftoverPlan }>
  readonly plan: ThreadPlan
}

const limit = 200

/**
 * The last look at each thread's clean-up, for the card beside the thread: opening a thread shows it and searches
 * nothing. It lives as long as the server and holds the 200 threads looked at last. A look that began before something
 * was removed is not kept, because it may still list what is gone.
 */
export const makeKnownLooks = () => {
  const looks = new Map<string, Look>()
  let changes = 0

  return {
    of: (thread: string): Look | undefined => looks.get(thread),
    /** Call before looking; the answer keeps what was found, unless something was removed meanwhile. */
    begin: () => {
      // oxlint-disable-next-line antislop/no-passthrough-variable -- a snapshot: `changes` may move before the look is kept.
      const began = changes
      return (thread: string, look: Look): void => {
        const kept = looks.get(thread)
        if (began !== changes || (kept !== undefined && kept.at > look.at)) return
        looks.delete(thread)
        looks.set(thread, look)
        const oldest = looks.keys().next()
        if (looks.size > limit && oldest.done !== true) looks.delete(oldest.value)
      }
    },
    /** Something was removed, landed, abandoned or released: what was seen before it no longer holds. */
    forget: (): void => {
      changes++
      looks.clear()
    },
  }
}
