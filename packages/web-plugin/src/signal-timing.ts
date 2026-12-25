import type { TransportClient } from '@notrecode/transport/client'
import { Clock, Effect, Option } from 'effect'
import { IslandInstance } from './island.ts'
import { pageOpens, patience, WaitingLine } from './waiting-line.ts'

/**
 * When a view hears a change it follows (`change-signals.ts`): what only matters once a connection was lost or a view is
 * hidden. A chunk of its own, loaded by the page a second after it mounts (`page-views.ts` of the web app): behind the
 * first paint, and in memory before a connection drops, when nothing can be fetched.
 */

/** How often at most a hidden view looks whether it is back, while the page around it changes (a streamed answer). */
const lookEvery = '50 millis'

/** Whether the layout draws this panel now: the body on screen names its panel, and a folded area has no box. */
const isDrawn = (panel: string): boolean => {
  const body = document.querySelector(`[data-wb-body="${CSS.escape(panel)}"]`)
  return body !== null && (body.checkVisibility?.() ?? true)
}

/** The page's next change that can bring a panel back: its browser tab looked at, another tab in its place, its area drawn or unfolded. */
const pageChanged = Effect.callback<void>(resume => {
  const changed = () => resume(Effect.void)
  const observer = new MutationObserver(changed)
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['data-wb-body', 'data-collapsed', 'data-bottom-maximized'],
  })
  document.addEventListener('visibilitychange', changed)
  return Effect.sync(() => {
    observer.disconnect()
    document.removeEventListener('visibilitychange', changed)
  })
})

/**
 * Ends once the view this runs in is on screen: its panel drawn, and its browser tab the one looked at. A view behind
 * another tab leaves the document while its subscriptions keep running. A view that is no panel of the layout (a header's
 * chip) goes away with what it is drawn in, so it only waits for the browser tab. Outside a browser every view is shown.
 */
const untilShown: Effect.Effect<void> = Effect.gen(function* () {
  if (globalThis.document === undefined) return
  const instance = Option.getOrUndefined(yield* Effect.serviceOption(IslandInstance))
  const isPanel = instance?.live?.(instance.id) === true
  while (document.visibilityState === 'hidden' || (isPanel && !isDrawn(instance.id))) {
    yield* pageChanged
    yield* Effect.sleep(lookEvery)
  }
})

/**
 * After a lost connection, the turn of the reads around the messages: once each thread on the page has its messages again,
 * or 2 s later. A server that has just started answers slowly, and the text comes first.
 */
const afterMessages = Effect.fn('waiting line return')(function* (client: TransportClient) {
  const line = WaitingLine.of(client)
  const until = (yield* Clock.currentTimeMillis) + patience
  line.holds.delete(pageOpens)
  for (const key of line.threads) line.holds.set(key, until)
  yield* line.read(Effect.void, 'returns')
})

export const signalTiming = { untilShown, afterMessages }
