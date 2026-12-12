import { Effect, Queue, Stream } from 'effect'

/**
 * The page's own word between the Update NOTREcode panel and the status bar's chip: each answer the panel gets (a read, a
 * fetch, an update) says how many revisions the checkout is behind, so the chip follows without reading or polling
 * itself. Both islands load this one module, so it lives once per page.
 */
const listeners = new Set<(behind: number) => void>()

export class UpdateSignal {
  static readonly publish = (behind: number) =>
    Effect.sync(() => {
      for (const listener of listeners) listener(behind)
    })

  static readonly changes: Stream.Stream<number> = Stream.callback<number>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (behind: number) => {
          Queue.offerUnsafe(queue, behind)
        }
        listeners.add(listener)
        return listener
      }),
      listener => Effect.sync(() => listeners.delete(listener)),
    ),
  )
}
