import type { HotCandidate } from './swap.ts'

/** What a served module publishes: the candidate, before the save that produced it names the file to look at. */
export type Published = Omit<HotCandidate, 'label'>

/**
 * The subscribers of one `--hot` run. They live in a module Vite never re-evaluates together with the screens: `entry.ts`
 * is the module a save replaces, so a subscription it registered itself would be forgotten on the first update. Editing
 * this file is the one case that loses them, and `--hot` then serves no candidate until it restarts.
 */
const listeners = new Set<(published: Published) => void>()

/** Subscribes a sink; the returned function unsubscribes it, so a TUI that exited leaves nothing behind. */
export const subscribe = (listener: (published: Published) => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Offers one candidate: the code a module evaluates to after an accepted save. */
export const publish = (published: Published) => {
  for (const listener of listeners) listener(published)
}
