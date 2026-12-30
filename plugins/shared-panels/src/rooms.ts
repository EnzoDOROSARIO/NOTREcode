import { type PanelPlace, SharedPanelRefused, type SharedPanelsLookElement } from '@notrecode/runtime-contracts/shared-panel-feed'
import { Clock, Effect, PubSub, Scope, Stream } from 'effect'

/** The most often one view's place goes out to the others: ten a second, the latest always sent. */
const showEveryMillis = 100

/** Who looks: a person, the name presence gives them, and whether they may be shown. */
export interface Looker {
  readonly person: string
  /** As presence names them (`presenceIdOf`), so the page that follows them finds their view. */
  readonly participant: string
  readonly name: string | null
  readonly seen: boolean
}

interface View {
  readonly person: string
  readonly participant: string
  name: string | null
  readonly session: string
  at: PanelPlace | null
  shown: boolean
  sentAt: number
  waiting: boolean
}

const notLooking = () =>
  new SharedPanelRefused({
    reason: 'not-looking',
    message: 'This view does not look at the panel with that session, so nobody can be shown where it is.',
    hint: 'Look at the panel with sharedPanels.look and the same `session` first, then say where you are.',
  })

/**
 * The people who look at each panel, in this server process alone, and nowhere stored: a view is in its room while its
 * look lasts. A room is one view id of one kind, since a place is told in that view's content.
 */
export const makeRooms = Effect.gen(function* () {
  const scope = yield* Scope.Scope
  const rooms = new Map<string, Map<string, View>>()
  const events = yield* PubSub.unbounded<{ readonly room: string; readonly element: SharedPanelsLookElement }>()

  const peopleOf = (room: string): SharedPanelsLookElement => ({
    _tag: 'People',
    people: [...(rooms.get(room)?.values() ?? [])].flatMap(view =>
      view.shown ? [{ person: view.person, participant: view.participant, name: view.name, session: view.session, at: view.at }] : [],
    ),
  })
  const announce = (room: string) => PubSub.publish(events, { room, element: peopleOf(room) })

  const leave = (room: string, view: View) =>
    Effect.suspend(() => {
      const views = rooms.get(room)
      // A view that came back with the same session took this one's place: it stays.
      if (views?.get(view.session) !== view) return Effect.void
      views.delete(view.session)
      if (views.size === 0) rooms.delete(room)
      return view.shown ? announce(room) : Effect.void
    })

  /**
   * Who is in the room and where they move, for as long as the scope lasts. A person joins with their session; somebody
   * who may not be shown, or a program, only hears the others.
   */
  const join = (room: string, session: string, looker: Looker | undefined) =>
    Effect.gen(function* () {
      // Subscribe first: the list sent at the join is then the first thing heard.
      const subscription = yield* PubSub.subscribe(events)
      const heard = Stream.fromSubscription(subscription).pipe(
        Stream.filter(event => event.room === room),
        Stream.map(event => event.element),
      )
      if (looker === undefined) return Stream.concat(Stream.succeed(peopleOf(room)), heard)

      const views = rooms.get(room) ?? new Map<string, View>()
      rooms.set(room, views)
      const taken = views.get(session)
      if (taken !== undefined && taken.person !== looker.person) {
        return yield* new SharedPanelRefused({
          reason: 'bad-value',
          message: 'Another person looks at this panel with the same session.',
          hint: 'Open the panel again: each view picks a new session.',
        })
      }
      const view: View = {
        person: looker.person,
        participant: looker.participant,
        name: looker.name,
        session,
        at: null,
        shown: looker.seen,
        sentAt: Number.NEGATIVE_INFINITY,
        waiting: false,
      }
      views.set(session, view)
      yield* Effect.addFinalizer(() => leave(room, view))
      if (!view.shown) return Stream.concat(Stream.succeed(peopleOf(room)), heard)
      yield* announce(room)

      return heard
    })

  const moved = (room: string, view: View) => PubSub.publish(events, { room, element: { _tag: 'Moved', session: view.session, at: view.at } })

  /** Sends a view's place, at most every `showEveryMillis`: a place that comes sooner waits, and the latest one goes. */
  const send = (room: string, view: View) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const wait = view.sentAt + showEveryMillis - now
      if (wait <= 0) {
        view.sentAt = now
        return yield* moved(room, view)
      }
      if (view.waiting) return
      view.waiting = true
      yield* Effect.forkIn(
        Effect.gen(function* () {
          yield* Effect.sleep(wait)
          view.waiting = false
          view.sentAt = yield* Clock.currentTimeMillis
          if (view.shown) yield* moved(room, view)
        }),
        scope,
      )
    })

  /** Where a view is now; false when the others do not see the person, who may have hidden since. */
  const show = (room: string, session: string, looker: Looker, at: PanelPlace | null) =>
    Effect.gen(function* () {
      const view = rooms.get(room)?.get(session)
      if (view === undefined || view.person !== looker.person) return yield* notLooking()
      if (!looker.seen) {
        if (!view.shown) return false
        view.shown = false
        view.at = null
        yield* announce(room)
        return false
      }
      view.at = at
      view.name = looker.name
      if (!view.shown) {
        view.shown = true
        yield* announce(room)
        return true
      }
      yield* send(room, view)

      return true
    })

  /**
   * Removes a person who may no longer be shown from every room they look at, at once, without waiting for their next
   * move; it never shows anybody, who comes back at their next `show`. Answers how many of their views it removed.
   */
  const hide = (looker: Looker) =>
    Effect.gen(function* () {
      if (looker.seen) return 0
      let removed = 0
      for (const [room, views] of rooms) {
        const theirs = [...views.values()].filter(view => view.person === looker.person && view.shown)
        for (const view of theirs) {
          view.shown = false
          view.at = null
        }
        removed += theirs.length
        if (theirs.length > 0) yield* announce(room)
      }

      return removed
    })

  return { join, show, hide }
})
