import { Mount } from '@effect/ui'
import { Effect, Queue, Stream } from 'effect'

/**
 * Whether a panel is on screen: one behind a tab or folded away stays mounted but has no box, so it stops intersecting.
 * A panel whose reads cost something stops them while it is not drawn. A hidden browser tab is `PageVisibility`'s part.
 */
export const PanelDrawn = Mount.makeStream('PanelDrawn', { args: {} }, (node: Element) =>
  Stream.callback<boolean>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof IntersectionObserver === 'undefined') return undefined
        const observer = new IntersectionObserver(entries => {
          const last = entries.at(-1)
          if (last !== undefined) Queue.offerUnsafe(queue, last.isIntersecting)
        })
        observer.observe(node)
        return observer
      }),
      observer => Effect.sync(() => observer?.disconnect()),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)
