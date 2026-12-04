import { Effect, Queue, Stream } from 'effect'

const listeners = new Set<(pickerId: string) => void>()

/**
 * Opens a folder picker another view draws, by its id: the composer's folded folder chip opens the picker of its
 * new-thread page. A request nobody listens to is dropped, as a click on nothing is.
 */
export const folderPicker = {
  open: (pickerId: string): void => {
    for (const listener of listeners) listener(pickerId)
  },
  requests: Stream.callback<string>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (pickerId: string) => Queue.offerUnsafe(queue, pickerId)
        listeners.add(listener)
        return listener
      }),
      listener => Effect.sync(() => listeners.delete(listener)),
    ),
  ),
}
