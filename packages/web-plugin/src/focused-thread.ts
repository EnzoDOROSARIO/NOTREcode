import { Context, Effect, Layer, Queue, Stream } from 'effect'
import { focusedThreadAttribute } from './page-focus.ts'

const page = () => (typeof globalThis.document === 'undefined' ? undefined : globalThis.document.documentElement)

/**
 * The page's focused thread as a view reads it: the value now (`''` for none, and outside a page), and `changes`,
 * which starts with it and says each change once. The observer is on before the first value is read, so a change in
 * between is never lost.
 */
export const current = (): string => page()?.getAttribute(focusedThreadAttribute) ?? ''

const changes = Stream.callback<string>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const read = () => Queue.offerUnsafe(queue, current())
      const observer = new MutationObserver(read)
      const root = page()
      if (root !== undefined) observer.observe(root, { attributes: true, attributeFilter: [focusedThreadAttribute] })
      read()
      return observer
    }),
    observer => Effect.sync(() => observer.disconnect()),
  ),
).pipe(Stream.changes)

/**
 * `switches(toMessage)`: each later focus as a message, the value at subscription left out (a mount reads it with
 * `current`). What a view mounted for the page, such as a status bar item, follows instead of an input naming the thread.
 */
export const focusedThread = {
  current,
  changes,
  switches: <A>(toMessage: (thread: string) => A): Stream.Stream<A> => changes.pipe(Stream.drop(1), Stream.map(toMessage)),
}

export class FocusedThread extends Context.Service<FocusedThread, typeof focusedThread>()('notrecode/web/FocusedThread') {
  /** The page's focused thread, for a component that follows it: provided with its other Commands. */
  static readonly layer = Layer.succeed(FocusedThread, focusedThread)
}
