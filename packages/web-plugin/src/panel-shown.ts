import { Mount } from '@effect/ui'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { IslandInstance } from './island.ts'
import { PageVisibility } from './visibility.ts'

/** Where each hosted view is on screen now, by its instance id. A view no host marks has no entry and counts as shown. */
const places = new Map<string, Set<Element>>()
const moves = new EventTarget()

const mark = (instance: string, node: Element, shown: boolean) => {
  const nodes = places.get(instance) ?? new Set()
  places.set(instance, nodes)
  if (shown) nodes.add(node)
  else nodes.delete(node)
  moves.dispatchEvent(new Event(instance))
}

const isShown = (instance: string) => places.get(instance)?.size !== 0

/** Marks `node` as showing the instance until the scope closes, except while the panel around it is folded away (no box). */
const showing = (instance: string, node: Element) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      mark(instance, node, true)
      const panel = node.closest('[data-wb-body]')
      if (panel === null || typeof IntersectionObserver === 'undefined') return undefined
      const observer = new IntersectionObserver(entries => {
        const last = entries.at(-1)
        if (last !== undefined) mark(instance, node, last.isIntersecting)
      })
      observer.observe(panel)
      return observer
    }),
    observer =>
      Effect.sync(() => {
        observer?.disconnect()
        mark(instance, node, false)
      }),
  )

/**
 * The host's part: on the element around a hosted view. A view behind another tab leaves the document while its
 * subscriptions keep running, so the view cannot tell by itself.
 */
export const MarkShown = Mount.make('MarkShown', { args: { instance: Schema.String } }, (node: Element, _args, changes) =>
  changes.pipe(
    Stream.switchMap(({ instance }) => Stream.unwrap(Effect.as(showing(instance, node), Stream.never))),
    Stream.runDrain,
    Effect.andThen(Effect.never),
  ),
)

const hostShows = (instance: string): Stream.Stream<boolean> =>
  Stream.callback<boolean>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const moved = () => {
          Queue.offerUnsafe(queue, isShown(instance))
        }
        moves.addEventListener(instance, moved)
        moved()
        return moved
      }),
      moved => Effect.sync(() => moves.removeEventListener(instance, moved)),
    ),
  )

/** Whether the view this runs in is on screen, now and at each change: its panel drawn, and its browser tab the one looked at. */
export const viewShown = (): Stream.Stream<boolean> =>
  Stream.unwrap(
    Effect.map(Effect.serviceOption(IslandInstance), instance =>
      Option.match(instance, {
        onNone: () => PageVisibility.changes,
        onSome: ({ id }) => Stream.zipLatestWith(PageVisibility.changes, hostShows(id), (page, host) => page && host),
      }),
    ),
  )
