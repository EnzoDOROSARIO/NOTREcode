import { Effect, Queue, Stream } from 'effect'
import type { PaletteCommand } from '../ui-control/palette-command.ts'

/**
 * What the composer's pieces ask of each other and of the shell, outside their own Models: the `+` button opens the
 * menu of one composer (`menuId`, the menu host's id), a menu pick runs a page command the way a palette row does (the
 * shell's `PaletteCommandRan`), and a command that ran an operation on a thread says so, so a view showing what it
 * changed (the plan chip after `/plan`) reads it again.
 */
export type ComposerRequest =
  | { readonly _tag: 'OpenCommands'; readonly menuId: string }
  | { readonly _tag: 'RunPage'; readonly command: PaletteCommand }
  | { readonly _tag: 'Ran'; readonly threadId: string; readonly operation: string }
  /** ⋯'s folded folder chip: the folder picker named `pickerId` opens. */
  | { readonly _tag: 'OpenFolder'; readonly pickerId: string }

const listeners = new Set<(request: ComposerRequest) => void>()

/** Sends a request to every view listening now; one nobody listens to is dropped, as a click on nothing is. */
export const composerRequest = (request: ComposerRequest) => {
  for (const listener of listeners) listener(request)
}

/** Every request from now on, for as long as the stream runs. */
export const composerRequests: Stream.Stream<ComposerRequest> = Stream.callback<ComposerRequest>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = (request: ComposerRequest) => Queue.offerUnsafe(queue, request)
      listeners.add(listener)
      return listener
    }),
    listener => Effect.sync(() => listeners.delete(listener)),
  ),
)
