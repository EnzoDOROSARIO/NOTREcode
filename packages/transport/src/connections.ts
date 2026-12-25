import { Clock, Effect, Option, PubSub, Schema, Stream } from 'effect'
import type { Participant } from '@notrecode/kernel/invocation'
import type { ClientInfo } from './protocol.ts'

/**
 * Opt-in tracking of who is connected to a transport server and what they are running. The server creates one registry
 * and passes it to `makeTransportApp`, `serveSocket` (relay channels) and `serveHttp`, or leaves it out: absent, the
 * transport keeps its per-call path and pays nothing. Present, each session and in-flight call costs one map entry.
 *
 * State is memory only. A consumer that needs history subscribes to `subscribeOpened` / `subscribeClosed` (one record
 * per session, never per call) and persists it. Nothing here holds a token, a secret or an operation payload.
 */

/** How a session reached the server. */
export type SessionTransport = 'websocket' | 'relay' | 'http'

/**
 * How the caller proved who it is: a token, a paired device (relay), or a federation peer (a participant carrying an
 * installation).
 */
type SessionVia = 'token' | 'device' | 'peer'

type TrackedKind = 'invoke' | 'stream'

/** The participant a session speaks for, as the transport authenticated it. */
interface SessionParticipant {
  readonly id: string
  readonly kind: string
  readonly installation: string | null
}

/** One call running right now. `thread` is the input's top-level `thread` field when it has one; no other payload. */
interface InFlightCall {
  readonly requestId: string
  readonly operation: string
  readonly kind: TrackedKind
  readonly thread: string | null
  readonly since: number
}

/** One connection or HTTP client, as of the last change. */
export interface SessionRecord {
  readonly id: string
  readonly transport: SessionTransport
  readonly participant: SessionParticipant
  readonly via: SessionVia
  readonly client: ClientInfo | null
  readonly remoteAddress: string | null
  /** The address is not loopback (or the channel is a relay). */
  readonly remote: boolean
  readonly openedAt: number
  readonly lastSeenAt: number
  readonly closedAt: number | null
  readonly calls: number
  readonly inFlight: ReadonlyArray<InFlightCall>
  /** The browser login (`web.sessions` id) whose token opened it; null for any other credential. */
  readonly login: string | null
}

/** One call, as the consumer's call site knows it. */
export interface TrackedCall {
  readonly requestId: string
  readonly operation: string
  readonly kind: TrackedKind
  readonly input: unknown
}

/** What a caller hands `open`: who it authenticated, how it connected and from where. */
interface ConnectionOpenInfo {
  /** The connection id the server already uses (`c3`, `relay:<device>:<client>`); generated when absent. */
  readonly id?: string
  readonly transport: SessionTransport
  readonly participant: Participant
  readonly client?: ClientInfo | undefined
  readonly remoteAddress?: string | undefined
  /** The browser login the credential is, when a browser session opened it (`Authenticated.login`). */
  readonly login?: string | undefined
  /** Ends the connection from the server side (its socket closes); absent for HTTP, which has no connection to end. */
  readonly disconnect?: (() => void) | undefined
}

/** The tracking side of one session: the transport reports each call start and end, and the session's close. */
export interface ConnectionHandle {
  readonly started: (call: TrackedCall) => void
  readonly ended: (requestId: string) => void
  readonly close: () => void
}

export interface ConnectionRegistry {
  readonly open: (info: ConnectionOpenInfo) => ConnectionHandle
  /** An HTTP call has no connection to open: the record is reused while one client keeps calling from one address. */
  readonly touchHttp: (info: ConnectionOpenInfo & { readonly key: string }) => ConnectionHandle
  readonly snapshot: () => ReadonlyArray<SessionRecord>
  /** A signal, not a log: one element per change, the subscriber only re-reads `snapshot`. */
  readonly changes: Stream.Stream<void>
  readonly subscribeOpened: (listener: (record: SessionRecord) => void) => () => void
  readonly subscribeClosed: (listener: (record: SessionRecord) => void) => () => void
  /**
   * Ends one open session from the server side: its socket closes, which ends its calls and closes its record. False
   * when no open session has that id or it has no connection to end (HTTP). The client may dial again with the same
   * credential; revoking the credential is what keeps it out.
   */
  readonly disconnect: (id: string) => boolean
}

interface ConnectionRegistryOptions {
  /** How long an HTTP client's record survives without a call. Default 60 seconds. */
  readonly httpIdleMillis?: number | undefined
  /** Sessions tracked at once; beyond it a connection is served untracked. Default 1024. */
  readonly maxSessions?: number | undefined
}

const defaultHttpIdleMillis = 60_000

const defaultMaxSessions = 1024

const threadField = Schema.decodeUnknownOption(Schema.Struct({ thread: Schema.String.check(Schema.isMaxLength(200)) }))

const decodeThread = (input: unknown): string | null => {
  const decoded = threadField(input)
  return Option.isSome(decoded) ? decoded.value.thread : null
}

export const loopback = (address: string) => address === '::1' || address === 'localhost' || address.startsWith('127.') || address.startsWith('::ffff:127.')

const remoteOf = (transport: SessionTransport, remoteAddress: string | undefined): boolean => {
  if (transport === 'relay') return true
  return remoteAddress !== undefined && !loopback(remoteAddress)
}

const viaOf = (transport: SessionTransport, installation: string | null): SessionVia => {
  if (transport === 'relay') return 'device'
  return installation === null ? 'token' : 'peer'
}

interface Session {
  readonly id: string
  readonly transport: SessionTransport
  readonly participant: SessionParticipant
  readonly via: SessionVia
  readonly client: ClientInfo | null
  readonly remoteAddress: string | null
  readonly remote: boolean
  readonly openedAt: number
  lastSeenAt: number
  closedAt: number | null
  calls: number
  readonly inFlight: Array<InFlightCall>
  readonly login: string | null
  readonly disconnect: (() => void) | undefined
}

const recordOf = (session: Session): SessionRecord => ({
  id: session.id,
  transport: session.transport,
  participant: session.participant,
  via: session.via,
  client: session.client,
  remoteAddress: session.remoteAddress,
  remote: session.remote,
  openedAt: session.openedAt,
  lastSeenAt: session.lastSeenAt,
  closedAt: session.closedAt,
  calls: session.calls,
  inFlight: session.inFlight.map(call => ({ ...call })),
  login: session.login,
})

/**
 * A registry keyed by session id (WebSocket, relay) or by the HTTP client's key (`participant|address|kind|name`).
 * The clock is read synchronously so `open`/`started`/`close` stay plain function calls at the transport's call sites.
 */
export const makeConnectionRegistry = Effect.fn('transport connection registry')(function* (options: ConnectionRegistryOptions = {}) {
  const clock = yield* Effect.service(Clock.Clock)
  const changes = yield* PubSub.sliding<void>(1)
  const httpIdleMillis = options.httpIdleMillis ?? defaultHttpIdleMillis
  const maxSessions = options.maxSessions ?? defaultMaxSessions
  const context = yield* Effect.context<never>()
  const sessions = new Map<string, Session>()
  const openListeners = new Set<(record: SessionRecord) => void>()
  const closeListeners = new Set<(record: SessionRecord) => void>()
  let nextId = 0
  let warned = false

  const notify = () => PubSub.publishUnsafe(changes, undefined)

  const announceOpened = (session: Session) => {
    const record = recordOf(session)
    for (const listener of openListeners) listener(record)
  }

  const announceClosed = (session: Session) => {
    const record = recordOf(session)
    for (const listener of closeListeners) listener(record)
  }

  /** Drops HTTP records idle past the window; no timer, the same lazy check the presence plugin uses. */
  const dropIdleHttp = (now: number) => {
    let dropped = false
    for (const [key, session] of sessions) {
      if (session.transport !== 'http' || session.inFlight.length > 0 || now - session.lastSeenAt <= httpIdleMillis) continue
      sessions.delete(key)
      session.closedAt = now
      announceClosed(session)
      dropped = true
    }
    if (dropped) notify()
  }

  const track = (session: Session): ConnectionHandle => ({
    started: call => {
      const now = clock.currentTimeMillisUnsafe()
      session.calls += 1
      session.lastSeenAt = now
      session.inFlight.push({ requestId: call.requestId, operation: call.operation, kind: call.kind, thread: decodeThread(call.input), since: now })
      notify()
    },
    ended: requestId => {
      const index = session.inFlight.findIndex(call => call.requestId === requestId)
      if (index === -1) return
      session.inFlight.splice(index, 1)
      session.lastSeenAt = clock.currentTimeMillisUnsafe()
      notify()
    },
    close: () => {
      if (session.closedAt !== null) return
      session.closedAt = clock.currentTimeMillisUnsafe()
      for (const [key, current] of sessions) if (current === session) sessions.delete(key)
      announceClosed(session)
      notify()
    },
  })

  const untracked: ConnectionHandle = { started: () => {}, ended: () => {}, close: () => {} }

  /** Over the cap: serve the connection untracked (one warning line, never a failure). */
  const refuse = (): ConnectionHandle => {
    if (!warned) {
      warned = true
      Effect.runForkWith(context)(Effect.logWarning(`the connection registry holds ${maxSessions} sessions; further connections are served untracked`))
    }
    return untracked
  }

  const create = (info: ConnectionOpenInfo, id: string, now: number): Session => {
    const installation = info.participant.installation ?? null
    return {
      id,
      transport: info.transport,
      participant: { id: info.participant.id, kind: info.participant.kind, installation },
      via: viaOf(info.transport, installation),
      client: info.client ?? null,
      remoteAddress: info.remoteAddress ?? null,
      remote: remoteOf(info.transport, info.remoteAddress),
      openedAt: now,
      lastSeenAt: now,
      closedAt: null,
      calls: 0,
      inFlight: [],
      login: info.login ?? null,
      disconnect: info.disconnect,
    }
  }

  const open = (info: ConnectionOpenInfo): ConnectionHandle => {
    const now = clock.currentTimeMillisUnsafe()
    dropIdleHttp(now)
    if (sessions.size >= maxSessions) return refuse()
    const session = create(info, info.id ?? `s${++nextId}`, now)
    sessions.set(session.id, session)
    announceOpened(session)
    notify()
    return track(session)
  }

  const touchHttp = (info: ConnectionOpenInfo & { readonly key: string }): ConnectionHandle => {
    const now = clock.currentTimeMillisUnsafe()
    dropIdleHttp(now)
    const existing = sessions.get(info.key)
    if (existing !== undefined) {
      existing.lastSeenAt = now
      return track(existing)
    }
    if (sessions.size >= maxSessions) return refuse()
    const session = create(info, info.key, now)
    sessions.set(info.key, session)
    announceOpened(session)
    notify()
    return track(session)
  }

  return {
    open,
    touchHttp,
    snapshot: () => {
      dropIdleHttp(clock.currentTimeMillisUnsafe())
      return Array.from(sessions.values(), recordOf)
    },
    changes: Stream.fromPubSub(changes),
    subscribeOpened: listener => {
      openListeners.add(listener)
      return () => void openListeners.delete(listener)
    },
    subscribeClosed: listener => {
      closeListeners.add(listener)
      return () => void closeListeners.delete(listener)
    },
    disconnect: id => {
      const session = sessions.get(id)
      if (session === undefined || session.closedAt !== null || session.disconnect === undefined) return false
      session.disconnect()
      return true
    },
  } satisfies ConnectionRegistry
})

/** A key segment may never contain the separator, so no client name can forge another segment. */
const segment = (value: string) => value.replaceAll('|', '%7C')

/**
 * The HTTP key one client's calls share: the same participant, from the same address, as the same kind of client under
 * the same name. The kind and the name are both structural: a CLI and an SDK that both call themselves `notre` from one
 * address are two clients, not one. `version` stays metadata — an upgrade on the same machine and name is the same
 * client, not a new session — and a call with no client info groups with every other anonymous call from that address.
 */
export const httpClientKey = (options: {
  readonly participant: string
  readonly remoteAddress: string | undefined
  readonly client: ClientInfo | null | undefined
}) => {
  const client = options.client
  return `${segment(options.participant)}|${segment(options.remoteAddress ?? '')}|${client?.kind ?? ''}|${segment(client?.name ?? '')}`
}
