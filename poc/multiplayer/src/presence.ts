import { Effect } from 'effect'
import { type Actor, createActor, setup, types } from 'xstate'
import type { ParticipantRef, Presence } from './messages.ts'

interface Connection {
  readonly connectionId: string
  readonly participant: ParticipantRef
}

const withConnection = (connections: ReadonlyArray<Connection>, connection: Connection) => [
  ...connections,
  { connectionId: connection.connectionId, participant: connection.participant },
]
const withoutConnection = (connections: ReadonlyArray<Connection>, connectionId: string) =>
  connections.filter(connection => connection.connectionId !== connectionId)

/** Who is connected. `unattended` is the state the run must survive: no client, the agent keeps working. */
export const presenceMachine = setup({
  schemas: {
    context: types<{ readonly connections: ReadonlyArray<Connection> }>(),
    events: {
      connected: types<Connection>(),
      disconnected: types<{ readonly connectionId: string }>(),
    },
  },
}).createMachine({
  id: 'presence',
  context: { connections: [] },
  initial: 'unattended',
  states: {
    unattended: {
      on: {
        connected: ({ context, event }) => ({ target: 'attended', context: { connections: withConnection(context.connections, event) } }),
      },
    },
    attended: {
      on: {
        connected: ({ context, event }) => ({ context: { connections: withConnection(context.connections, event) } }),
        disconnected: ({ context, event }) => {
          const connections = withoutConnection(context.connections, event.connectionId)
          return connections.length === 0 ? { target: 'unattended', context: { connections } } : { context: { connections } }
        },
      },
    },
  },
})

export type PresenceActor = Actor<typeof presenceMachine>

/** The actor lives as long as the enclosing scope (the installation server). */
export const makePresenceActor = Effect.acquireRelease(
  Effect.sync(() => createActor(presenceMachine).start()),
  actor => Effect.sync(() => actor.stop()),
)

export const readPresence = (actor: PresenceActor): Presence => {
  const snapshot = actor.getSnapshot()
  return {
    state: snapshot.matches('attended') ? 'attended' : 'unattended',
    participants: snapshot.context.connections.map(connection => ({ id: connection.participant.id, kind: connection.participant.kind })),
  }
}
