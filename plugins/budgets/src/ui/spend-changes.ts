import { Effect, Queue, Stream } from 'effect'

/**
 * Settings › Budgets and the thread header's chip are two islands of one page: a write in Settings is the chip's
 * signal to read its spend again. A page-local channel, owned by the plugin, so the page hosts neither.
 */
const listeners = new Set<() => void>()

/** Every chip mounted on the page reads again. */
const announce = Effect.sync(() => {
  for (const listener of listeners) listener()
})

/** One pulse per write, while the subscriber runs. */
const changes: Stream.Stream<void> = Stream.callback<void>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = () => Queue.offerUnsafe(queue, undefined)
      listeners.add(listener)
      return listener
    }),
    listener => Effect.sync(() => listeners.delete(listener)),
  ),
)

export class SpendChanges {
  static readonly announce = announce
  static readonly changes = changes
}
