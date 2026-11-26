import { Clock, Duration, Effect, Option, Schema } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

/**
 * The relay: it pairs one installation (the host) with the devices that reach it through one rendezvous id, and moves
 * opaque strings between them. It never sees a key, a token or a plaintext frame: everything a device sends is a
 * record of the end-to-end channel (`channel.ts`), and the relay only adds which client a record belongs to.
 *
 * Only the holder of the installation key can host a rendezvous: the id is derived from the installation's Ed25519
 * public key, and the host signs a fresh challenge. Clients need no account; the channel authenticates them end to end.
 * Everything is bounded: frame size, clients per room, bytes buffered while the host is away, and messages per second.
 */
export const relayProtocol = 'maocode-relay/1'

export const HostToRelay = Schema.Union([
  /** Answers `Challenge`: the raw Ed25519 public key and its signature over the challenge. */
  Schema.TaggedStruct('Auth', { key: Schema.String, sig: Schema.String }),
  Schema.TaggedStruct('Data', { client: Schema.String, data: Schema.String }),
  Schema.TaggedStruct('Close', { client: Schema.String, code: Schema.Int, reason: Schema.String }),
])
export type HostToRelay = typeof HostToRelay.Type

export const RelayToHost = Schema.Union([
  Schema.TaggedStruct('Challenge', { nonce: Schema.String }),
  Schema.TaggedStruct('Ready', {}),
  Schema.TaggedStruct('Open', { client: Schema.String }),
  Schema.TaggedStruct('Data', { client: Schema.String, data: Schema.String }),
  Schema.TaggedStruct('Closed', { client: Schema.String }),
])
export type RelayToHost = typeof RelayToHost.Type

export const encodeHostFrame = Schema.encodeSync(Schema.fromJsonString(HostToRelay))
export const decodeHostFrame = Schema.decodeUnknownOption(Schema.fromJsonString(HostToRelay))
export const encodeRelayFrame = Schema.encodeSync(Schema.fromJsonString(RelayToHost))
export const decodeRelayFrame = Schema.decodeUnknownOption(Schema.fromJsonString(RelayToHost))

/** Close codes the relay uses, in the application range so clients can tell them from network drops. */
export const RelayCloseCodes = {
  /** The host left or was replaced; reconnect with backoff. */
  hostGone: 4100,
  /** A frame larger than `maxFrameBytes`, or one that does not decode. */
  policy: 4108,
  /** The room already holds `maxClientsPerRoom` clients. */
  full: 4129,
  /** Too many bytes buffered while the host was away. */
  backlog: 4113,
  /** The host failed its challenge. */
  unauthorized: 4401,
  /** Another authenticated host took over this rendezvous. */
  replaced: 4409,
} as const

export interface RelayLimits {
  readonly maxFrameBytes: number
  readonly maxClientsPerRoom: number
  /** Bytes a client may send before the host is there to receive them. */
  readonly maxBufferedBytes: number
  /** Sustained messages per second per connection, with `burst` on top; faster senders are paced, never closed. */
  readonly messagesPerSecond: number
  readonly burst: number
}

export const defaultRelayLimits: RelayLimits = {
  maxFrameBytes: 1024 * 1024,
  maxClientsPerRoom: 32,
  maxBufferedBytes: 256 * 1024,
  messagesPerSecond: 200,
  burst: 400,
}

/** One WebSocket as the hub sees it: it can only send text and close. */
export interface RelayPeer {
  readonly send: (text: string) => void
  readonly close: (code: number, reason: string) => void
}

const rendezvousLabel = new TextEncoder().encode(`${relayProtocol} rendezvous`)

/** The rendezvous id of an installation: base64url SHA-256 of a label and its raw Ed25519 public key, 32 characters. */
export const rendezvousOf = Effect.fn('relay rendezvous')(function* (publicKey: Uint8Array) {
  const digest = yield* Digest.Digest
  const input = new Uint8Array(rendezvousLabel.length + publicKey.length)
  input.set(rendezvousLabel)
  input.set(publicKey, rendezvousLabel.length)
  return Base64Url.encode(yield* Effect.orDie(digest.digest(Digest.sha256, input))).slice(0, 32)
})

/** What the host signs to prove it holds the key behind the rendezvous id. */
const hostChallengePayload = (rendezvous: string, nonce: string) => new TextEncoder().encode(`${relayProtocol} host ${rendezvous} ${nonce}`)

interface Bucket {
  tokens: number
  at: number
}

interface ClientSlot {
  readonly peer: RelayPeer
  readonly bucket: Bucket
  /** Frames sent before a host was there to take them. */
  backlog: Array<string>
  backlogBytes: number
}

interface HostSlot {
  readonly peer: RelayPeer
  readonly bucket: Bucket
  readonly nonce: string
  authenticated: boolean
}

interface Room {
  host: HostSlot | undefined
  readonly clients: Map<string, ClientSlot>
}

export interface HubConnection {
  readonly receive: (text: string) => Effect.Effect<void, never, Signature.Signature | Digest.Digest>
  readonly closed: Effect.Effect<void>
}

export interface RelayHub {
  readonly connectHost: (rendezvous: string, peer: RelayPeer) => Effect.Effect<HubConnection, never, SecureRandom.SecureRandom>
  /** `None` when the room is full: the peer was closed with `full`. */
  readonly connectClient: (rendezvous: string, peer: RelayPeer) => Effect.Effect<Option.Option<HubConnection>, never, SecureRandom.SecureRandom>
  /** Rooms with a host or a client, for tests and status. */
  readonly rooms: Effect.Effect<number>
}

/** One token per frame, refilled at `messagesPerSecond` and capped at `burst`; waits for the next token instead of dropping. */
const waitForTurn = (bucket: Bucket, limits: RelayLimits) =>
  Effect.gen(function* () {
    const rate = Math.max(1, limits.messagesPerSecond)
    for (;;) {
      const now = yield* Clock.currentTimeMillis
      bucket.tokens = Math.min(limits.burst, bucket.tokens + ((now - bucket.at) / 1_000) * rate)
      bucket.at = now
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1
        return
      }
      yield* Effect.sleep(Duration.millis(Math.max(1, Math.ceil(((1 - bucket.tokens) / rate) * 1_000))))
    }
  })

/**
 * The relay state for one process (Node) or one Durable Object (a single room). Not tied to a socket library: an
 * adapter turns each WebSocket into a `RelayPeer` and feeds its text frames to `receive`.
 */
export const makeRelayHub = (limits: RelayLimits = defaultRelayLimits): RelayHub => {
  const rooms = new Map<string, Room>()
  const roomOf = (id: string) => {
    const existing = rooms.get(id)
    if (existing !== undefined) return existing
    const room: Room = { host: undefined, clients: new Map() }
    rooms.set(id, room)
    return room
  }
  const forget = (id: string, room: Room) => {
    if (room.host === undefined && room.clients.size === 0) rooms.delete(id)
  }
  const newBucket = Effect.map(Clock.currentTimeMillis, at => ({ tokens: limits.burst, at }) satisfies Bucket)

  /**
   * A frame too large closes the connection, since nothing can be done with it. A frame that comes too fast waits for its
   * token: the peer's reader fiber is the one that waits, so the socket applies backpressure to that sender alone, and the
   * connection (for the installation, every paired device and peer) survives the burst.
   */
  const admit = (peer: RelayPeer, bucket: Bucket, text: string) =>
    Effect.gen(function* () {
      if (text.length > limits.maxFrameBytes) {
        peer.close(RelayCloseCodes.policy, 'frame too large')
        return false
      }
      yield* waitForTurn(bucket, limits)
      return true
    })

  const toHost = (room: Room, frame: RelayToHost) => {
    if (room.host?.authenticated === true) room.host.peer.send(encodeRelayFrame(frame))
  }

  const dropClients = (room: Room, code: number, reason: string) => {
    for (const client of room.clients.values()) client.peer.close(code, reason)
    room.clients.clear()
  }

  const connectHost: RelayHub['connectHost'] = (rendezvous, peer) =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom
      const nonce = Base64Url.encode(yield* random.randomBytes(24))
      const slot: HostSlot = { peer, bucket: yield* newBucket, nonce, authenticated: false }
      const room = roomOf(rendezvous)
      peer.send(encodeRelayFrame({ _tag: 'Challenge', nonce }))

      const authenticate = (key: string, sig: string) =>
        Effect.gen(function* () {
          const raw = Base64Url.decode(key)
          const signed = Base64Url.decode(sig)
          if (raw._tag === 'Failure' || signed._tag === 'Failure') return false
          if ((yield* rendezvousOf(raw.success)) !== rendezvous) return false
          const signature = yield* Signature.Signature
          return yield* Signature.publicKey(Signature.ed25519, raw.success).pipe(
            Effect.flatMap(publicKey => signature.verify(publicKey, signed.success, hostChallengePayload(rendezvous, nonce))),
            Effect.orElseSucceed(() => false),
          )
        })

      const receive: HubConnection['receive'] = text =>
        Effect.gen(function* () {
          if (!(yield* admit(peer, slot.bucket, text))) return
          const frame = decodeHostFrame(text)
          if (Option.isNone(frame)) return peer.close(RelayCloseCodes.policy, 'undecodable frame')
          const message = frame.value
          if (!slot.authenticated) {
            if (message._tag !== 'Auth' || !(yield* authenticate(message.key, message.sig)))
              return peer.close(RelayCloseCodes.unauthorized, 'host challenge failed')
            const previous = room.host
            if (previous !== undefined && previous !== slot) {
              previous.peer.close(RelayCloseCodes.replaced, 'another host took over this rendezvous')
              dropClients(room, RelayCloseCodes.hostGone, 'host replaced')
            }
            slot.authenticated = true
            room.host = slot
            peer.send(encodeRelayFrame({ _tag: 'Ready' }))
            for (const [client, waiting] of room.clients) {
              peer.send(encodeRelayFrame({ _tag: 'Open', client }))
              for (const data of waiting.backlog) peer.send(encodeRelayFrame({ _tag: 'Data', client, data }))
              waiting.backlog = []
              waiting.backlogBytes = 0
            }
            return
          }
          switch (message._tag) {
            case 'Auth':
              return
            case 'Data':
              return room.clients.get(message.client)?.peer.send(message.data)
            case 'Close': {
              const client = room.clients.get(message.client)
              room.clients.delete(message.client)
              return client?.peer.close(message.code, message.reason)
            }
          }
        })

      return {
        receive,
        closed: Effect.sync(() => {
          if (room.host !== slot) return forget(rendezvous, room)
          room.host = undefined
          dropClients(room, RelayCloseCodes.hostGone, 'host disconnected')
          forget(rendezvous, room)
        }),
      } satisfies HubConnection
    })

  const connectClient: RelayHub['connectClient'] = (rendezvous, peer) =>
    Effect.gen(function* () {
      const room = roomOf(rendezvous)
      if (room.clients.size >= limits.maxClientsPerRoom) {
        peer.close(RelayCloseCodes.full, 'this rendezvous has too many clients')
        forget(rendezvous, room)
        return Option.none()
      }
      const random = yield* SecureRandom.SecureRandom
      const id = Base64Url.encode(yield* random.randomBytes(12))
      const slot: ClientSlot = { peer, bucket: yield* newBucket, backlog: [], backlogBytes: 0 }
      room.clients.set(id, slot)
      toHost(room, { _tag: 'Open', client: id })
      const connection: HubConnection = {
        receive: text =>
          Effect.gen(function* () {
            if (!(yield* admit(peer, slot.bucket, text))) return
            if (room.host?.authenticated === true) return toHost(room, { _tag: 'Data', client: id, data: text })
            // Frames are base64url, so characters are bytes.
            slot.backlogBytes += text.length
            if (slot.backlogBytes > limits.maxBufferedBytes) {
              room.clients.delete(id)
              return peer.close(RelayCloseCodes.backlog, 'the installation is offline and the buffer is full')
            }
            slot.backlog.push(text)
          }),
        closed: Effect.sync(() => {
          if (room.clients.get(id) === slot) {
            room.clients.delete(id)
            toHost(room, { _tag: 'Closed', client: id })
          }
          forget(rendezvous, room)
        }),
      }
      return Option.some(connection)
    })

  return { connectHost, connectClient, rooms: Effect.sync(() => rooms.size) }
}

/** `/v1/rendezvous/<id>` with `?role=host|client`; `undefined` for any other path. */
const parseRelayPath = (url: string): { readonly rendezvous: string; readonly role: 'host' | 'client' } | undefined => {
  const parsed = new URL(url, 'http://relay.invalid')
  const match = /^\/v1\/rendezvous\/([A-Za-z0-9_-]{16,64})$/.exec(parsed.pathname)
  const role = parsed.searchParams.get('role')
  if (match?.[1] === undefined || (role !== 'host' && role !== 'client')) return undefined
  return { rendezvous: match[1], role }
}

/** The relay's addressing: what a host signs to claim a rendezvous, and the WebSocket path both sides dial. */
export const Rendezvous = { challengePayload: hostChallengePayload, parsePath: parseRelayPath }
