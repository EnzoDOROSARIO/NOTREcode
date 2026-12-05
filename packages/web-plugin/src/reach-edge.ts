import { Mount } from '@effect/ui'
import { Effect, Queue, Schema, Stream } from 'effect'

/**
 * How far ahead every paged list reads its next page (owner round 21, item 2): while its loaded end is still two of its
 * screens away, so a reader scrolling at any normal pace never meets a "Loading…" row. The one rule for the VCS graph,
 * the thread list, the timeline's earlier messages and any list that pages on scroll.
 */
export const prefetchScreens = 2

/** The nearest ancestor that scrolls vertically: the box the margin is measured in (the viewport when there is none). */
const scrollBox = (node: Element): Element | null => {
  for (let parent = node.parentElement; parent !== null; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY
    if (overflow === 'auto' || overflow === 'scroll') return parent
  }
  return null
}

const attached = (node: Element) => (node.isConnected ? Effect.void : Effect.callback<void>(resume => void requestAnimationFrame(() => resume(Effect.void))))

/**
 * Says when a list's loaded edge comes within `prefetchScreens` of its scroll box: an observer on a sentinel drawn at that
 * edge (`end` below the last row, `start` above the first, as a timeline that reads older pages upwards). An observer
 * reports a change of reach, not reach itself: key the sentinel by what is loaded (the count, the oldest row), so each
 * page mounts a fresh observer that reports at once when the page that arrived still leaves the edge in reach.
 */
export const ReachEdge = Mount.makeStream('ReachEdge', { args: { edge: Schema.Literals(['start', 'end']) } }, (node: Element, { edge }) =>
  Stream.callback<void>(queue =>
    Effect.acquireRelease(
      // A mount runs as its node is drawn, maybe before it joins the page: its scroll box has no computed style until then.
      attached(node).pipe(
        Effect.map(() => {
          const ahead = `${prefetchScreens * 100}%`
          const observer = new IntersectionObserver(
            entries => {
              if (entries.some(entry => entry.isIntersecting)) Queue.offerUnsafe(queue, undefined)
            },
            { root: scrollBox(node), rootMargin: edge === 'end' ? `0px 0px ${ahead} 0px` : `${ahead} 0px 0px 0px` },
          )
          observer.observe(node)
          return observer
        }),
      ),
      observer => Effect.sync(() => observer.disconnect()),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)
