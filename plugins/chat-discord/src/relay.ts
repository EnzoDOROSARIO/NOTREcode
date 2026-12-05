import type { ChatHandlers } from '@maocode/chat-bridge/contracts'
import { Duration, Effect, Schedule, Schema } from 'effect'
import { Socket } from 'effect/socket'
import { decodeRelayEvent, encodeRelayRequest, type RelayRequest } from './relay-wire.ts'

/** The relay socket closed or failed; the caller reconnects and the object replays everything not acked. */
class RelayDropped extends Schema.TaggedError<RelayDropped>()('RelayDropped', { message: Schema.String }) {}

interface RelayClientOptions {
  readonly socket: Socket.Socket
  /** The Worker's `RELAY_TOKEN`, sent as the first frame. */
  readonly token: string
  /** The bot's user id and the places to read: the server's bindings and listened channels. */
  readonly watch: Extract<RelayRequest, { readonly _tag: 'Watch' }>
  /** What each command's autocomplete offers (`models.list`, `agents.list`, efforts). */
  readonly choices: ReadonlyArray<{ readonly name: string; readonly choices: ReadonlyArray<string> }>
  readonly handlers: Pick<ChatHandlers, 'message' | 'command'>
  /** A button press; unanswered presses get a private "not handled" line. */
  readonly component?: (component: { readonly customId: string; readonly place: string; readonly authorId: string }) => Effect.Effect<string>
}

const textOf = (chunk: string | Uint8Array) => (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk))

/**
 * One relay session from the owner's maocode server to the Cloudflare object: say hello with the token, publish the
 * watch list and autocomplete choices, then hand each event to the same handlers the Gateway listener feeds, acking it
 * only after its handler returned. A message whose handler never ran is delivered again on the next session.
 */
const runRelaySession = (options: RelayClientOptions) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Acquiring the reader dials; the writer's frames wait for that connection.
      const reader = yield* options.socket.reader.pipe(
        Effect.mapError(error => new RelayDropped({ message: `the relay socket failed (${error.reason._tag})` })),
      )
      const writer = yield* options.socket.writer
      const send = (request: RelayRequest) => writer.write(encodeRelayRequest(request))
      const handle = (raw: string) =>
        Effect.gen(function* () {
          const decoded = decodeRelayEvent(raw)
          if (decoded._tag === 'None') return
          const event = decoded.value
          switch (event._tag) {
            case 'Message':
              yield* options.handlers.message(event.message)
              break
            case 'Command': {
              const answer = yield* options.handlers.command(event.command)
              if (answer._tag === 'Reply') yield* send({ _tag: 'Answer', id: event.command.id, text: answer.text })
              break
            }
            case 'Component': {
              const text = options.component === undefined ? 'This button is not handled by this maocode server.' : yield* options.component(event.component)
              yield* send({ _tag: 'Answer', id: event.component.id, text })
              break
            }
          }
          yield* send({ _tag: 'Ack', seq: event.seq })
        })
      yield* send({ _tag: 'Hello', token: options.token })
      yield* send(options.watch)
      yield* Effect.forEach(options.choices, choice => send({ _tag: 'Choices', name: choice.name, choices: choice.choices }), { discard: true })
      // Events are handled one at a time in seq order, so an ack never covers an event that is still running.
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- relay events are handled in seq order
      while (true) {
        const chunks = yield* reader.pull.pipe(Effect.mapError(error => new RelayDropped({ message: `the relay socket closed (${error.reason._tag})` })))
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- relay events are handled in seq order
        for (const chunk of chunks) yield* handle(textOf(chunk))
      }
    }),
  )

/** The relay socket on this host's global WebSocket (Node 22+), dialed per session: `wss://<worker>/relay/socket`. */
const relaySocket = (url: string) => Socket.makeWebSocket(url).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))

/** A resident relay connection: each dropped session reconnects after a backoff capped at a minute. */
const runRelay = (options: Omit<RelayClientOptions, 'socket'> & { readonly url: string }) =>
  Effect.gen(function* () {
    const socket = yield* relaySocket(options.url)
    return yield* runRelaySession({ ...options, socket })
  }).pipe(Effect.retry({ schedule: Schedule.min([Schedule.exponential(Duration.seconds(1)), Schedule.spaced(Duration.minutes(1))]) }))

/** The owner's server side of the relay: one session on a socket, the socket itself, and the resident reconnecting loop. */
export class RelayClient {
  static readonly session = runRelaySession
  static readonly socket = relaySocket
  static readonly run = runRelay
}
