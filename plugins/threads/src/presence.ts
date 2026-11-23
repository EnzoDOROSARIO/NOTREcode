import { type Actor, createActor, setup, types } from 'xstate'
import type { ParticipantRef, Presence } from './contracts.ts'

interface Watcher {
  readonly watcherId: string
  readonly participant: ParticipantRef
}

const stateFor = (watchers: ReadonlyArray<Watcher>) => (watchers.some(watcher => watcher.participant.kind === 'human') ? '.attended' : '.unattended')

const transition = (watchers: ReadonlyArray<Watcher>) => ({ target: stateFor(watchers), context: { watchers } })

/**
 * Presence of one thread. `unattended` is the state a run must survive (no human watching, the agent keeps working);
 * it has a name so run logic and UIs can observe it. Agents watching their own thread do not make it attended.
 */
const presenceMachine = setup({
  schemas: {
    context: types<{ readonly watchers: ReadonlyArray<Watcher> }>(),
    events: {
      watched: types<Watcher>(),
      unwatched: types<{ readonly watcherId: string }>(),
    },
  },
}).createMachine({
  id: 'presence',
  context: { watchers: [] },
  initial: 'unattended',
  // The state is derived from who watches, so both states take the same events; agents may come and go while unattended.
  on: {
    watched: ({ context, event }) => transition([...context.watchers, { watcherId: event.watcherId, participant: event.participant }]),
    unwatched: ({ context, event }) => transition(context.watchers.filter(watcher => watcher.watcherId !== event.watcherId)),
  },
  states: { unattended: {}, attended: {} },
})

type PresenceActor = Actor<typeof presenceMachine>

/** One actor per watched thread, created on the first watcher and stopped when the last one leaves. */
export const makePresence = () => {
  const actors = new Map<string, PresenceActor>()
  const watch = (thread: string, watcher: Watcher) => {
    const actor = actors.get(thread) ?? createActor(presenceMachine).start()
    actors.set(thread, actor)
    actor.send({ type: 'watched', ...watcher })
  }
  const unwatch = (thread: string, watcherId: string) => {
    const actor = actors.get(thread)
    if (!actor) return
    actor.send({ type: 'unwatched', watcherId })
    if (actor.getSnapshot().context.watchers.length > 0) return
    actor.stop()
    actors.delete(thread)
  }
  const read = (thread: string): Presence => {
    const snapshot = actors.get(thread)?.getSnapshot()
    if (!snapshot) return { thread, state: 'unattended', watchers: [] }
    return {
      thread,
      state: snapshot.matches('attended') ? 'attended' : 'unattended',
      watchers: snapshot.context.watchers.map(watcher => watcher.participant),
    }
  }
  return { watch, unwatch, read }
}
