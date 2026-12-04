import { Effect, Queue, Schema, Stream } from 'effect'

/**
 * What the shell root publishes for its child panels: a child is made once with its props (`shell/children.ts` keeps one
 * per entry and params), so a fact the root changes later — the thread it shows, the threads open in other panels —
 * reaches a panel through this channel instead of through a new child, which would throw away its rows, scroll and
 * search (`plans/30-effect-ui.md`, phase 3).
 */
export const ShellSnapshot = Schema.Struct({
  /** The thread the main column shows, so the list rows can mark it current. */
  activeThreadId: Schema.String,
  /** The threads open in any panel: their rows never wear an unread badge. */
  openThreadIds: Schema.Array(Schema.String),
})
export type ShellSnapshot = typeof ShellSnapshot.Type

/** A channel of its own: one per page, and one per test, so a suite never reads another's snapshot. */
export interface ShellChannel {
  /** The shell's facts right now: an island reads this at init, before its subscription's first emission. */
  readonly current: () => ShellSnapshot
  /** The current snapshot on subscribe, then every distinct one the shell publishes. */
  readonly changes: Stream.Stream<ShellSnapshot>
  /** Publishes the facts the shell just drew with; the same facts again publish nothing. */
  readonly publish: (next: ShellSnapshot) => void
}

const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const sameSnapshot = (left: ShellSnapshot, right: ShellSnapshot): boolean =>
  left.activeThreadId === right.activeThreadId && sameIds(left.openThreadIds, right.openThreadIds)

export const makeShellChannel = (initial: ShellSnapshot = { activeThreadId: '', openThreadIds: [] }): ShellChannel => {
  let current = initial
  const listeners = new Set<(snapshot: ShellSnapshot) => void>()
  return {
    current: () => current,
    changes: Stream.callback<ShellSnapshot>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (snapshot: ShellSnapshot) => Queue.offerUnsafe(queue, snapshot)
          listeners.add(listener)
          listener(current)
          return listener
        }),
        listener => Effect.sync(() => listeners.delete(listener)),
      ),
    ),
    publish: next => {
      if (sameSnapshot(current, next)) return
      current = next
      for (const listener of listeners) listener(next)
    },
  }
}

/** The page's channel: the shell publishes in its view (`shell/shell-view.ts`), the thread list reads it. */
export const shellChannel = makeShellChannel()
