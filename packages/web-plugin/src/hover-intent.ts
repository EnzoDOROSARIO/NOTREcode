import { Subscription } from '@effect/ui'
import type { PreviewCard } from '@effect/ui-kit'
import { Duration, Effect, Queue, Schema, Stream } from 'effect'
import { PointerPoint, SafeTriangle } from './safe-triangle.ts'

/**
 * One hover card shared by a list of items (Linear's sidebar, VS Code's activity bar peek, GitHub's hovercards): it opens
 * once the pointer rests on an item, follows the pointer to a neighbour while it is open, and lingers a moment after the
 * pointer leaves. A mouse on its way from the item to the card (`SafeTriangle`) keeps it, whatever it crosses.
 */
export const HoverIntent = Schema.Struct({
  /** The item the pointer or keyboard focus is on (`''` none). */
  pointing: Schema.String,
  /** The item whose card is open (`''` none). */
  open: Schema.String,
  /** Where the mouse left the open item, until it reaches the card or gives up on it; `null` when it did not (focus). */
  from: Schema.NullOr(PointerPoint),
})
export type HoverIntent = typeof HoverIntent.Type

/** Where a `mouseleave` happened, as a component's own message carries it; `null` for a `blur`. */
export const LeftAt = Schema.NullOr(PointerPoint)

const idle: HoverIntent = { pointing: '', open: '', from: null }

let previewCard: typeof PreviewCard | undefined

/** ui-kit's card, fetched while the pointer rests (the sidebar and status bar are on every page, their cards are not). */
const loadPreviewCard = Effect.tryPromise(() => import('@effect/ui-kit/PreviewCard')).pipe(
  Effect.map(module => {
    previewCard = module.PreviewCard
  }),
  Effect.ignore,
)

/**
 * Emits `message` when the mouse moves outside the elements `selector` matches. `mouseleave` alone misses two ways out: a
 * browser sends none for an item that moved out from under a still pointer (a list that re-sorts), and an item that
 * keyboard focus opened was never entered. `mousemove` is a real move: scrolling under a still pointer sends none.
 */
const movedOff = <Message>(selector: string, message: Message) =>
  Stream.callback<Message>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const page = globalThis.document
        const moved = (event: MouseEvent) => {
          if (!(event.target instanceof Element && event.target.closest(selector) !== null)) Queue.offerUnsafe(queue, message)
        }
        page.addEventListener('mousemove', moved, { capture: true, passive: true })
        return () => page.removeEventListener('mousemove', moved, { capture: true })
      }),
      unlisten => Effect.sync(unlisten),
    ).pipe(Effect.andThen(Effect.never)),
  )

export const hoverIntent = {
  idle,
  /** The `at` of a `mouseleave` payload. */
  at: (payload: { readonly x?: number | undefined; readonly y?: number | undefined }): typeof LeftAt.Type =>
    payload.x === undefined || payload.y === undefined ? null : { x: payload.x, y: payload.y },
  /**
   * The pointer came onto an item, or onto the open item's card: an open card follows it there, unless the mouse only
   * crosses the item on its way to the card; a closed one waits for the rest.
   */
  pointed: (state: HoverIntent, id: string): HoverIntent => {
    if (state.open === '') return { pointing: id, open: '', from: null }
    if (state.from !== null && id !== state.open) return { ...state, pointing: id }
    return { pointing: id, open: id, from: null }
  },
  /** Keyboard focus came onto an item: its card opens at once, as a focused trigger's does. */
  focused: (id: string): HoverIntent => ({ pointing: id, open: id, from: null }),
  /** The pointer left an item: the card stays open for the linger, or for as long as a mouse that left `at` heads for it. */
  left: (state: HoverIntent, id: string, at: typeof LeftAt.Type = null): HoverIntent =>
    state.pointing === id ? { pointing: '', open: state.open, from: id === state.open ? at : state.from } : state,
  /** The pointer rested on the item it still points at, or gave up on the card for it: its card opens. */
  rested: (state: HoverIntent, id: string): HoverIntent => (state.pointing === id ? { pointing: id, open: id, from: null } : state),
  closed: (): HoverIntent => idle,
  /** A close ui-kit's card asks for on its own hover timing: this intent decides that, so the card is not closed twice. */
  owns: (reason: string) => reason === 'trigger-hover',
  /** The card to draw an open item with, once a rest loaded it (`rested` waits for it): nothing before. */
  previewCard: () => previewCard,
  /** What a rest waits for: a scene that rests by message loads it first. */
  loadPreviewCard,
  /**
   * Two timers and two watches: `<key>-rest` opens the card of an item the pointer stayed on, once the card's chunk is in too,
   * `<key>-linger` closes an open card nothing points at any more. Both are keyed by the item, so moving on restarts them.
   * `<key>-aim` holds the card while the mouse travels to it (`card` selects it), then opens the item it gave up for.
   * `<key>-off` tells a list whose items move or take focus that the mouse is no longer on the pointed one (`item` selects it).
   */
  subscriptions: <Rested, Closed, Left = never>(options: {
    readonly key: string
    readonly state: HoverIntent
    readonly card: string
    readonly rested: (id: string) => Rested
    readonly closed: () => Closed
    readonly off?: { readonly item: (id: string) => string; readonly left: (id: string) => Left }
    readonly restMillis?: number
    readonly lingerMillis?: number
  }) => {
    const { off } = options
    const { from, open, pointing } = options.state
    const lingerMillis = options.lingerMillis ?? 150
    const after = <Message>(millis: number, message: Message) => Stream.fromEffect(Effect.sleep(Duration.millis(millis)).pipe(Effect.as(message)))
    return [
      pointing !== '' && open === ''
        ? Subscription.make(`${options.key}-rest`, pointing, id =>
            Stream.fromEffect(
              Effect.all([Effect.sleep(Duration.millis(options.restMillis ?? 450)), loadPreviewCard], { concurrency: 2, discard: true }).pipe(
                Effect.as(options.rested(id)),
              ),
            ),
          )
        : false,
      pointing === '' && open !== '' && from === null ? Subscription.make(`${options.key}-linger`, open, () => after(lingerMillis, options.closed())) : false,
      from !== null && open !== ''
        ? Subscription.make(`${options.key}-aim`, [open, pointing, from.x, from.y], ([, onto, x, y]) =>
            SafeTriangle.gaveUp({ from: { x, y }, card: options.card }).pipe(
              Stream.flatMap((how): Stream.Stream<Rested | Closed> => {
                if (onto !== '') return Stream.make(options.rested(onto))
                return how === 'still' ? Stream.make(options.closed()) : after(lingerMillis, options.closed())
              }),
            ),
          )
        : false,
      off !== undefined && pointing !== ''
        ? Subscription.make(`${options.key}-off`, pointing, id => movedOff(`${off.item(id)}, ${options.card}`, off.left(id)))
        : false,
    ] as const
  },
}
