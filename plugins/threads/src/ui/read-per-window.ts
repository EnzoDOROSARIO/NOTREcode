import { PageVisibility } from '@notrecode/web-plugin/visibility'
import { type Duration, Effect, Stream } from 'effect'

/** The shortest time between two reads a thread's changes ask for. */
const refreshWindow = '2 seconds'

/**
 * When a reader of a busy source should read again: at the first change at once, then at most once per `window` while
 * changes keep coming. Changes that arrive inside a window ask for one read at its end, so the last one is never lost.
 * While the page is hidden its changes ask for nothing; the first read after it is shown answers them all.
 */
export const readPerWindow =
  ({ window = refreshWindow }: { readonly window?: Duration.Input } = {}) =>
  <A, E, R>(changes: Stream.Stream<A, E, R>): Stream.Stream<void, E, R> =>
    changes.pipe(
      Stream.as(undefined),
      // Holds the newest change that came while the window below is closed or the page is hidden.
      PageVisibility.whenShown,
      Stream.flatMap(() => Stream.concat(Stream.succeed(undefined), Stream.drain(Stream.fromEffect(Effect.sleep(window))))),
    )
