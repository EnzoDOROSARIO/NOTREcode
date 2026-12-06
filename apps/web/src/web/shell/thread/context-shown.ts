import { Mount } from '@effect/ui'
import { Effect, Queue, Stream } from 'effect'

/**
 * Whether the context column is on screen beside the conversation, each time that changes. The pane's width decides it in
 * CSS (`styles.context` in `thread-panel-part.ts`: 56rem and more, and a card to show), so the measure reads the column's
 * own box instead of a second breakpoint: the header and the composer's dock then draw a fact the column shows only where
 * it does not (`contextPlace`).
 */
export const ContextShown = Mount.makeStream('ContextShown', { args: {} }, (host: Element) =>
  Stream.callback<boolean>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const measure = () => Queue.offerUnsafe(queue, host.getClientRects().length > 0)
        // A box that stops being drawn reports a zero size, and one drawn again its width: both come back here.
        const resized = new ResizeObserver(measure)
        resized.observe(host)
        measure()
        return () => resized.disconnect()
      }),
      stop => Effect.sync(stop),
    ),
  ).pipe(Stream.changes),
)

/**
 * Where the column stands in a thread panel, the `context` slot param of the header and the composer's dock (one home per
 * fact, owner round 44): `column` while its cards are on screen, `folded` to its toggle, `strip` when the pane draws no
 * column (a narrow pane, a phone, a thread with no card). `shown` is measured: the pane's width decides it in CSS.
 */
export const contextPlace = (input: { readonly shown: boolean; readonly open: boolean | null }): 'column' | 'folded' | 'strip' =>
  !input.shown ? 'strip' : input.open === false ? 'folded' : 'column'
