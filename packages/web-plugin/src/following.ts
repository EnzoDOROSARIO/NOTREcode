import { Effect, Queue, Stream } from 'effect'
import { followingAttribute } from './page-focus.ts'

const page = () => (typeof globalThis.document === 'undefined' ? undefined : globalThis.document.documentElement)

/** Who the page follows now: a participant id, `''` for nobody (and outside a page). */
const current = (): string => page()?.getAttribute(followingAttribute) ?? ''

/** The value now, then each change once; the observer is on before the first read, so no change in between is lost. */
const changes = Stream.callback<string>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const read = () => Queue.offerUnsafe(queue, current())
      const observer = new MutationObserver(read)
      const root = page()
      if (root !== undefined) observer.observe(root, { attributes: true, attributeFilter: [followingAttribute] })
      read()
      return observer
    }),
    observer => Effect.sync(() => observer.disconnect()),
  ),
).pipe(Stream.changes)

/**
 * Who the page follows, as a view reads it: `current()` at init, then `switches(toMessage)` for a subscription, each later
 * change as a message (a plugin module has no `Stream` of its own to map with).
 */
export const following = {
  current,
  changes,
  switches: <A>(toMessage: (participant: string) => A): Stream.Stream<A> => changes.pipe(Stream.drop(1), Stream.map(toMessage)),
}
