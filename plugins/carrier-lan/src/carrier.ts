import type { KeyIdentity } from '@maocode/federation/identity'
import { Host } from '@maocode/host'
import { CarrierDialFailed, CarrierMalformed, CarrierWriteFailed, type Carrier, type CarrierPath } from '@maocode/relay/carrier'
import { Cause, Context, Deferred, Effect, Exit, Layer, Option, Ref, Schema, Scope } from 'effect'
import { Mac, SecureRandom } from 'effect/crypto'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Socket } from 'effect/socket'
import { openBytes, type SocketBytes } from './bytes.ts'
import { bindAddressOf, dialTimeoutOf, hostnamesOf, type LanOptions } from './config.ts'
import { frameRecord, framedLength, headerBytes, helloMaterial, maxRecordBytes, nonceSource, tagHolds, tagOf } from './framing.ts'

/**
 * The LAN carrier of the path ladder: one TCP connection between two installations on the same local network, carrying the
 * same opaque records the relay carries. The end-to-end channel (`@maocode/relay`'s `channel.ts`) runs unchanged over it,
 * so what crosses the network is ciphertext: the LAN path changes the latency, never the trust.
 *
 * A peer is found through the existing signalling, with no multicast. `listen` binds a port and answers a reach that lists
 * the local addresses of the machine; the relay's offer (or a portal link) carries those addresses to the paired other
 * side, which dials them, each with a short timeout, while the relay stays the fallback.
 *
 * Both ends prove their key before a single channel record moves. The listener sends a fresh nonce, the dialer answers
 * with an HMAC over the connection's own words keyed by the installation seed both sides already hold, and the listener
 * answers the same way: a peer that holds another key is refused at the socket, so the LAN listener never speaks to a
 * stranger, and the dialer never talks to an address that answered for another installation.
 */

/** What a peer sends to prove its key: its did, the listener's nonce, and the tag over the connection's words. */
const LanProof = Schema.Struct({
  v: Schema.Literal(1),
  /** The prover's side of the handshake. */
  role: Schema.Literals(['listener', 'dialer']),
  /** The did whose seed proves it. */
  prover: Schema.String.check(Schema.isStartingWith('did:key:z')),
  /** The listener's fresh nonce; `''` in the listener's own lines. */
  nonce: Schema.String,
  /** The dialer's own candidate address, which both sides word the handshake with: `''` in the listener's lines. */
  from: Schema.String,
  /** The tag; `''` in the listener's first line, which only opens the handshake. */
  proof: Schema.String,
})
type LanProof = typeof LanProof.Type

const encodeProof = Schema.encodeSync(Schema.fromJsonString(LanProof))
const decodeProof = Schema.decodeUnknownOption(Schema.fromJsonString(LanProof))

/** The line a peer writes: one JSON line, newline-terminated. */
const line = (value: LanProof) => `${encodeProof(value)}\n`

/** What a peer answers with: the same did, the nonce it was given, the tag both sides can recompute. */
const prove = (options: {
  readonly identity: KeyIdentity
  readonly role: LanProof['role']
  readonly nonce: string
  readonly from: string
  readonly hello: string
}) =>
  Effect.map(tagOf({ seed: options.identity.seed, hello: options.hello }), proof =>
    line({ v: 1, role: options.role, prover: options.identity.did, nonce: options.nonce, from: options.from, proof }),
  )

/** Whether a peer's line carries the tag this installation's seed gives for the connection's words. */
const proven = (options: { readonly identity: KeyIdentity; readonly proof: LanProof; readonly hello: string }) =>
  tagHolds({ seed: options.identity.seed, hello: options.hello, tag: options.proof.proof })

/** A LAN handshake is a few JSON lines: anything longer is not one, and ends the connection. */
const handshakeLimit = 4_096

const hint = 'Check that both machines are on the same network and that `carrier-lan.bindAddr` is reachable there; the path ladder falls back to the relay.'

const refused = (message: string, why = hint) => new CarrierDialFailed({ kind: 'lan', message, hint: why })

const malformed = (message: string) => new CarrierMalformed({ message: `${message}; the path ladder falls back to the relay on the next connection` })

const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const utf8 = new TextEncoder()
const fromUtf8 = new TextDecoder()

/** A fresh nonce per connection: the runtime's random source, encoded. */
const nonceOf = Effect.flatMap(SecureRandom.SecureRandom, nonceSource)

/** The crypto every proof needs, on WebCrypto, so the same code runs in Node and Bun. */
export const lanCryptoLayer = Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const concat = (left: Uint8Array, right: Uint8Array) => {
  if (left.length === 0) return right
  if (right.length === 0) return left
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

/** Reads whole JSON lines off a socket's bytes, keeping what followed the last one for the records that come next. */
const lineReader = (bytes: SocketBytes) =>
  Effect.gen(function* () {
    const pull = bytes.pull
    const empty: Uint8Array = new Uint8Array(0)
    const pending = yield* Ref.make(empty)
    const read = Effect.gen(function* () {
      while (true) {
        const buffered = yield* Ref.get(pending)
        const end = buffered.indexOf(0x0a)
        if (end !== -1) {
          yield* Ref.set(pending, buffered.subarray(end + 1))
          return fromUtf8.decode(buffered.subarray(0, end))
        }
        if (buffered.length > handshakeLimit) return yield* Effect.fail(refused('a LAN handshake line was too long'))
        const chunk = yield* pull.pipe(Effect.mapError(cause => refused(`the LAN peer stopped answering: ${String(cause)} ${JSON.stringify(cause)}`)))
        yield* Ref.set(pending, concat(buffered, chunk))
      }
    })
    return { read, pending, bytes }
  })

/** A `Carrier` over one proven socket: records framed with their 2-byte length, writes serialized, the path both report. */
const carrierOn = (options: { readonly path: CarrierPath; readonly socket: Socket.Socket; readonly bytes: SocketBytes; readonly pending: Uint8Array }) =>
  Effect.gen(function* () {
    const pull = options.bytes.pull
    const writer = yield* options.socket.writer
    const remaining: Uint8Array = options.pending
    const buffer = yield* Ref.make(remaining)
    const receive = Effect.gen(function* () {
      while (true) {
        const buffered = yield* Ref.get(buffer)
        if (buffered.length >= headerBytes) {
          const length = framedLength(buffered)
          if (buffered.length >= headerBytes + length) {
            yield* Ref.set(buffer, buffered.subarray(headerBytes + length))
            return buffered.subarray(headerBytes, headerBytes + length)
          }
        }
        const chunk = yield* pull.pipe(Effect.mapError(cause => malformed(`the LAN connection to ${options.path.via} ended: ${describe(cause)}`)))
        yield* Ref.set(buffer, concat(buffered, chunk))
      }
    })
    const send = (record: Uint8Array) =>
      record.length > maxRecordBytes
        ? Effect.fail(new CarrierWriteFailed({ message: `a ${record.length}-byte record exceeds the 2-byte frame (${maxRecordBytes} bytes)` }))
        : writer
            .write(frameRecord(record))
            .pipe(
              Effect.mapError(
                cause => new CarrierWriteFailed({ message: `the LAN connection to ${options.path.via} did not take the record: ${describe(cause)}` }),
              ),
            )
    return { path: options.path, receive, send } satisfies Carrier
  })

export interface LanReach {
  /** `host:port` candidates a peer on this network dials, richest first. */
  readonly addresses: ReadonlyArray<string>
}

/**
 * A listener once it is bound: the address a peer can reach it at, and the accept that answers the next peer that proves
 * the key. Bounded so the socket-server implementation never leaks into a caller.
 */
export interface LanListener<E> {
  readonly reach: LanReach
  readonly accept: Effect.Effect<Carrier, E>
}

export interface LanCarriers {
  readonly settings: { readonly bindAddr: string; readonly dialTimeoutMs: number }
  /** Binds the listener for the caller's scope and answers where a peer can reach it, before waiting for one. */
  readonly listen: (options: {
    readonly identity: KeyIdentity
    readonly transient?: boolean | undefined
  }) => Effect.Effect<LanListener<never>, CarrierDialFailed, Scope.Scope>
  /**
   * Dials one reach: every address at once, the first that answers and proves the installation's key wins, and no
   * candidate past `dialTimeoutMs`. Fails with the recovery path, never a socket error.
   */
  readonly dial: (options: { readonly identity: KeyIdentity; readonly reach: LanReach }) => Effect.Effect<Carrier, CarrierDialFailed, Scope.Scope>
}

/** What a consumer reads to pick the LAN as a path; absent from the context when the opt-in plugin is off. */
export class LanCarrier extends Context.Service<LanCarrier, LanCarriers>()('maocode/carrier-lan/LanCarrier') {}

/**
 * The addresses a peer on this network dials: loopback first (two installations on one machine, and the only candidate a
 * loopback bind answers), then every other IPv4 address of the machine, then its internal IPv6 ones when asked for. A
 * candidate that does not answer costs the dial timeout and nothing else.
 */
export const LanReaches = {
  addressesOf: (options: {
    readonly bound: string
    readonly port: number
    readonly hostnames: boolean
    readonly listing: ReadonlyArray<{ readonly address: string; readonly family: string; readonly internal: boolean }>
  }) => {
    const dialable = (address: string) => (address.includes(':') ? `[${address}]:${options.port}` : `${address}:${options.port}`)
    const wildcard = options.bound === '0.0.0.0' || options.bound === '::'
    const named = !wildcard && (options.bound.startsWith('127.') || options.bound === '::1' || options.listing.some(entry => entry.address === options.bound))
    const ipv4 = options.listing.filter(entry => entry.family === 'IPv4' && !entry.internal).map(entry => dialable(entry.address))
    const ipv6 = options.hostnames ? options.listing.filter(entry => entry.family === 'IPv6' && entry.internal).map(entry => dialable(entry.address)) : []
    return [...new Set([...(wildcard || named ? [dialable('127.0.0.1')] : []), ...ipv4, ...ipv6])]
  },
}

export const reachAddresses = LanReaches.addressesOf

/** Everything the listener's socket server needs that does not depend on a per-call input. */
const bound = (options: LanOptions) => {
  const bindAddr = bindAddressOf(options)
  const at = bindAddr.lastIndexOf(':')
  return {
    bindAddr,
    host: bindAddr.slice(0, at) || '0.0.0.0',
    port: Number(bindAddr.slice(at + 1)),
    timeout: dialTimeoutOf(options),
    hostnames: hostnamesOf(options),
  }
}

/**
 * Binds the listener and serves every connection that proves the installation key; it lives as long as the caller's
 * scope. Each connection is served in a scope of its own: the serve loop asks for the next peer at once, while the one it
 * handed over keeps its socket until its channel ends.
 */
const listenOn = (settings: ReturnType<typeof bound>) => (input: { readonly identity: KeyIdentity }) =>
  Effect.gen(function* () {
    const accepted = yield* Deferred.make<Carrier>()
    const server = yield* NodeSocketServer.make({ host: settings.host, port: settings.port }).pipe(
      Effect.mapError(cause =>
        refused(
          `the LAN listener did not bind ${settings.bindAddr}: ${describe(cause)}`,
          'Choose an address this machine has as `carrier-lan.bindAddr` (`127.0.0.1:0` for loopback only); the path ladder falls back to the relay.',
        ),
      ),
    )
    const address = server.address
    if (address._tag !== 'InetAddressV4' && address._tag !== 'InetAddressV6')
      return yield* Effect.fail(refused('the LAN listener bound no internet address', 'Leave `carrier-lan.bindAddr` unset so it binds every interface.'))
    const outer = yield* Effect.scope
    yield* Effect.forkScoped(
      server
        .run((socket: Socket.Socket) =>
          Effect.gen(function* () {
            const connection = yield* Scope.fork(outer, 'sequential')
            // The connection's probe and then its channel: a stranger is dropped, a proven peer stays open.
            const exit = yield* Effect.exit(Scope.provide(handshakeOn(input)(socket).pipe(Effect.provide(lanCryptoLayer), Effect.orDie), connection))
            if (Exit.isFailure(exit)) {
              yield* Scope.close(connection, Exit.void)
              yield* Effect.logDebug('lan carrier peer refused', { reason: Cause.pretty(exit.cause).split('\n')[0] ?? '' })
              return
            }
            yield* Deferred.succeed(accepted, exit.value)
          }),
        )
        .pipe(Effect.asVoid),
    )
    const host = yield* Host
    const listing = yield* host.networkAddresses
    const reach = { addresses: reachAddresses({ bound: address.address.toString(), port: address.port, hostnames: settings.hostnames, listing }) }
    return { reach, accept: Deferred.await(accepted) }
  })

/** One accepted connection: the listener's nonce, the dialer's proof checked against the installation seed, then records. */
const handshakeOn =
  (input: { readonly identity: KeyIdentity }) =>
  // The socket errors a refused stranger produces (a reset read) are logged by the caller, never surfaced to a peer.
  (socket: Socket.Socket) =>
    Effect.gen(function* () {
      const via = yield* describePeer
      const nonce = yield* nonceOf
      const lines = yield* lineReader(yield* openBytes(socket))
      const writer = yield* socket.writer
      yield* writer.write(utf8.encode(line({ v: 1, role: 'listener', prover: input.identity.did, nonce, from: '', proof: '' })))
      const sent = decodeProof(yield* lines.read)
      if (Option.isNone(sent)) return yield* Effect.fail(refused('the LAN dialer sent no valid proof line'))
      // The dialer's own candidate words the proof, so both ends hash what that candidate means, not how the kernel
      // labelled the source address on each side.
      const hello = helloMaterial({ prover: sent.value.prover, address: sent.value.from, nonce })
      if (sent.value.role !== 'dialer' || !(yield* proven({ identity: input.identity, proof: sent.value, hello })))
        return yield* Effect.fail(refused(`${sent.value.prover} does not hold the key of this installation; it was not let in`))
      const answer = yield* prove({ identity: input.identity, role: 'listener', nonce, from: '', hello })
      yield* writer.write(utf8.encode(answer))
      return yield* carrierOn({ path: { kind: 'lan', via }, socket, bytes: lines.bytes, pending: yield* Ref.get(lines.pending) })
    })

/** Dials every candidate at once; the first that answers and proves the key wins, the rest are interrupted. */
const dialOne = (options: { readonly identity: KeyIdentity; readonly timeout: number; readonly candidates: ReadonlyArray<string> }) => (address: string) =>
  Effect.gen(function* () {
    const socket = yield* NodeSocket.makeNet({ host: addressHost(address), port: addressPort(address), openTimeout: options.timeout }).pipe(
      Effect.mapError(cause => refused(`no LAN address answered within ${options.timeout} ms: ${options.candidates.join(', ')} (${describe(cause)})`)),
    )
    const lines = yield* lineReader(yield* openBytes(socket))
    const opened = decodeProof(yield* lines.read)
    if (Option.isNone(opened) || opened.value.role !== 'listener') return yield* Effect.fail(refused(`${address} did not open a LAN handshake`))
    const hello = helloMaterial({ prover: options.identity.did, address, nonce: opened.value.nonce })
    const writer = yield* socket.writer
    yield* writer.write(utf8.encode(yield* prove({ identity: options.identity, role: 'dialer', nonce: '', from: address, hello })))
    const back = decodeProof(yield* lines.read)
    const expected = helloMaterial({ prover: opened.value.prover, address, nonce: opened.value.nonce })
    if (Option.isNone(back) || back.value.role !== 'listener' || !(yield* proven({ identity: options.identity, proof: back.value, hello: expected })))
      return yield* Effect.fail(refused(`${address} answered as ${opened.value.prover}, which does not hold this installation's key`))
    return yield* carrierOn({ path: { kind: 'lan', via: address }, socket, bytes: lines.bytes, pending: yield* Ref.get(lines.pending) })
  })

/** Every dial failure but an interruption means "not this candidate": the caller reports them all once, with the reach. */
const dialOn = (timeout: number) => (options: { readonly identity: KeyIdentity; readonly reach: LanReach }) =>
  Effect.suspend(() => {
    const candidates = options.reach.addresses.slice(0, 8)
    if (candidates.length === 0) return Effect.fail(refused('the LAN reach lists no address'))
    return Effect.raceAll(candidates.map(dialOne({ identity: options.identity, timeout, candidates }))).pipe(
      // One candidate off this network never answers: its budget is the timeout, and the others keep going.
      Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.fail(refused(`no LAN address answered within ${timeout} ms: ${candidates.join(', ')}`)) }),
      Effect.catchCause(cause =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.fail(refused(`no LAN candidate completed the handshake: ${Cause.pretty(cause).split('\n')[0] ?? ''}`)),
      ),
    )
  })

/**
 * Provides the crypto a proof needs, keeping the effect's own scope and error: `Effect.provide` cannot say it leaves
 * those alone, so the two callers below state the types they know.
 */
const make = (effect: Effect.Effect<unknown, unknown, Scope.Scope | Mac.Mac | SecureRandom.SecureRandom>) => Effect.provide(effect, lanCryptoLayer)

export const makeLanCarrier = (options: LanOptions = {}): LanCarriers => {
  const settings = bound(options)
  return {
    settings: { bindAddr: settings.bindAddr, dialTimeoutMs: settings.timeout },
    // SAFETY: the crypto services are exactly what `make` provides; the error union comes from `listenOn` and `dialOn`.
    listen: (input: { readonly identity: KeyIdentity }) => make(listenOn(settings)(input)) as Effect.Effect<LanListener<never>, CarrierDialFailed, Scope.Scope>,
    dial: (input: { readonly identity: KeyIdentity; readonly reach: LanReach }) =>
      make(dialOn(settings.timeout)(input)) as Effect.Effect<Carrier, CarrierDialFailed, Scope.Scope>,
  }
}

/** The peer end of an accepted connection, as the path names it: the socket Node handed the server. */
const describePeer = Effect.gen(function* () {
  const net = yield* Effect.serviceOption(NodeSocket.NetSocket)
  if (Option.isNone(net)) return 'lan'
  const remote = net.value.remoteAddress
  return remote === undefined ? 'lan' : `${remote}:${net.value.remotePort ?? 0}`
})

/** `host:port` split back for a dial: IPv6 arrives bracketed. */
const addressHost = (address: string) => (address.startsWith('[') ? address.slice(1, address.indexOf(']')) : address.slice(0, address.lastIndexOf(':')))
const addressPort = (address: string) => Number(address.slice(address.lastIndexOf(':') + 1))

/** The opt-in capability: consumers read `LanCarrier` from the context and fall back when it is absent. */
export const lanCarrierLayer = (options: LanOptions = {}): Layer.Layer<LanCarrier> => Layer.succeed(LanCarrier, makeLanCarrier(options))
