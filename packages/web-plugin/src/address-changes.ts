import { Stream } from 'effect'

/**
 * The page put a view's own parameters back in the address bar as the view showed again (`PageUrl.scope`'s stash): a
 * `replaceState`, which fires no `popstate`, so the shell says it with this event and every view reads its URL again.
 */
export const urlRestoredEvent = 'notrecode:url-restored'

/**
 * The address bar changed under the page: Back, Forward, or a view's parameters put back as it shows again. Empty
 * outside a browser (a test, a worker).
 */
export const addressChanges: Stream.Stream<void> = Stream.suspend(() =>
  typeof globalThis.window === 'undefined'
    ? Stream.empty
    : Stream.merge(
        Stream.fromEventListener<PopStateEvent>(globalThis.window, 'popstate'),
        Stream.fromEventListener<Event>(globalThis.window, urlRestoredEvent),
      ).pipe(Stream.map(() => undefined)),
)
