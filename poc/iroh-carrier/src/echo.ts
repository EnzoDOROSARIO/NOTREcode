import { Effect, Fiber, type Scope } from 'effect'
import { type Iroh, loadIroh } from './native.ts'

/**
 * The I1 spike: two iroh endpoints on loopback exchanging an echo, offline — no relay, no address lookup, no discovery.
 *
 * Nothing here is product code. It measures what `plugins/carrier-iroh` would build on: the binding loads, a bind and a
 * connect complete on loopback, a 1 MiB payload crosses as framed messages, and the endpoint id is a key we already own.
 * `poc/iroh-carrier/README.md` carries the numbers and the limits.
 */

/** The ALPN the spike negotiates; the real carrier would use `maocode-carrier/1`. */
const ALPN = Array.from(new TextEncoder().encode('maocode-iroh-spike/1'))

/** What one message costs to frame: a 4-byte big-endian length, as the carrier's 2-byte one would. */
const FRAME = 4

/** One message per write, so the copy through the binding's JavaScript array stays 64 KiB, as the real carrier's reads do. */
export const CHUNK = 64 * 1024

export type BoundEndpoint = Awaited<ReturnType<ReturnType<Iroh['Endpoint']['builder']>['bind']>>

export interface EchoMeasurement {
  readonly echoedBytes: number
  readonly messages: number
  readonly bindMillis: number
  readonly connectMillis: number
  readonly echoMillis: number
  /** The selected path once the connection is open; offline it must be the direct loopback one. */
  readonly path: { readonly isIp: boolean; readonly isRelay: boolean; readonly remoteAddr: string; readonly rttMs: number } | undefined
  readonly peerEndpointId: string
}

const millisSince = (started: number) => Number((performance.now() - started).toFixed(2))
const arrayOf = (bytes: Uint8Array): Array<number> => Array.from(bytes)
const fail = (what: string) => (cause: unknown) => new Error(`${what}: ${String(cause)}`)

const frame = (size: number): Array<number> => {
  const header = new Uint8Array(FRAME)
  new DataView(header.buffer).setUint32(0, size, false)
  return arrayOf(header)
}

/** Loads the binding, or fails with the reason a platform without a prebuild gives. */
export const loadBinding = Effect.tryPromise({ try: loadIroh, catch: fail('the iroh binding did not load') })

/**
 * Binds one endpoint on loopback, offline: `applyMinimal` installs only the crypto provider (no relays, no address
 * lookup), `relayMode(disabled)` states it, and `bindAddr('127.0.0.1:0')` keeps every byte on this machine. The key is
 * the installation's 32-byte Ed25519 seed when given, a random one otherwise.
 */
export const bindEndpoint = (
  iroh: Iroh,
  options: { readonly seed?: Uint8Array | undefined },
): Effect.Effect<{ readonly endpoint: BoundEndpoint; readonly bindMillis: number }, Error, Scope.Scope> => {
  const started = performance.now()
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        const builder = iroh.Endpoint.builder()
        builder.applyMinimal()
        builder.relayMode(iroh.RelayMode.disabled())
        builder.bindAddr('127.0.0.1:0')
        builder.alpns([ALPN])
        if (options.seed !== undefined) builder.secretKey(arrayOf(options.seed))
        return await builder.bind()
      },
      catch: fail('iroh could not bind a loopback endpoint'),
    }),
    endpoint => Effect.promise(() => endpoint.close()),
  ).pipe(Effect.map(endpoint => ({ endpoint, bindMillis: millisSince(started) })))
}

/** Serves one connection: read a message count, echo that many framed messages, wait for the client's ack, then return. */
const serveEcho = (endpoint: BoundEndpoint) =>
  Effect.tryPromise({
    try: async () => {
      const incoming = await endpoint.acceptNext()
      if (!incoming) throw new Error('the endpoint closed before a connection arrived')
      const connection = await (await incoming.accept()).connect()
      const stream = await connection.acceptBi()
      const count = new DataView(Uint8Array.from(await stream.recv.readExact(FRAME)).buffer).getUint32(0, false)
      let echoed = 0
      for (let index = 0; index < count; index += 1) {
        const size = new DataView(Uint8Array.from(await stream.recv.readExact(FRAME)).buffer).getUint32(0, false)
        const payload = Uint8Array.from(await stream.recv.readExact(size))
        await stream.send.writeAll([...frame(size), ...arrayOf(payload)])
        echoed += payload.length
      }
      await stream.send.finish()
      // The dialer acks only after it read everything; closing before that aborts the reply mid-flight.
      await stream.recv.readExact(FRAME)
      return echoed
    },
    catch: fail('the echo responder failed'),
  })

/**
 * One echo over loopback: the responder binds with a random key, the dialer connects to the responder's bound socket
 * address with the responder's endpoint id, sends `options.chunks` framed messages, reads every echo back, and acks.
 */
export const echoOnce = (options: { readonly chunks: number; readonly seed?: Uint8Array | undefined }): Effect.Effect<EchoMeasurement, Error, Scope.Scope> =>
  Effect.scoped(
    Effect.gen(function* () {
      const iroh = yield* loadBinding
      const responder = yield* bindEndpoint(iroh, { seed: options.seed })
      const socket = responder.endpoint.boundSockets()[0]
      if (socket === undefined) return yield* Effect.fail(new Error('the endpoint reported no bound socket address'))
      const address = new iroh.EndpointAddr(responder.endpoint.id(), null, [socket])
      const dialer = yield* bindEndpoint(iroh, {})
      const serving = yield* Effect.forkScoped(serveEcho(responder.endpoint))
      const connectStarted = performance.now()
      const connection = yield* Effect.acquireRelease(
        Effect.tryPromise({ try: () => dialer.endpoint.connect(address, ALPN), catch: fail('the dial failed') }),
        settled => Effect.sync(() => settled.close(0n, [])),
      )
      const connectMillis = millisSince(connectStarted)
      const selected = connection.paths().find(path => path.isSelected)
      const payload = new Uint8Array(CHUNK)
      for (let index = 0; index < payload.length; index += 1) payload[index] = index % 251
      const echoStarted = performance.now()
      const stream = yield* Effect.tryPromise({ try: () => connection.openBi(), catch: fail('no bi-stream opened') })
      const echoed = yield* Effect.tryPromise({
        try: async () => {
          await stream.send.writeAll(frame(options.chunks))
          for (let index = 0; index < options.chunks; index += 1) {
            await stream.send.writeAll([...frame(payload.length), ...arrayOf(payload)])
          }
          let received = 0
          for (let index = 0; index < options.chunks; index += 1) {
            const size = new DataView(Uint8Array.from(await stream.recv.readExact(FRAME)).buffer).getUint32(0, false)
            const reply = await stream.recv.readExact(size)
            if (reply.length !== payload.length) throw new Error(`message ${index} came back ${reply.length} bytes, not ${payload.length}`)
            received += reply.length
          }
          await stream.send.writeAll(frame(0))
          await stream.send.finish()
          return received
        },
        catch: cause => new Error(`the echo did not complete: ${String(cause)}`),
      })
      const echoMillis = millisSince(echoStarted)
      const served = yield* Fiber.join(serving)
      if (served !== echoed) return yield* Effect.fail(new Error(`the responder echoed ${served} bytes, the dialer read ${echoed}`))
      return {
        echoedBytes: echoed,
        messages: options.chunks,
        bindMillis: responder.bindMillis,
        connectMillis,
        echoMillis,
        path: selected === undefined ? undefined : { isIp: selected.isIp, isRelay: selected.isRelay, remoteAddr: selected.remoteAddr, rttMs: selected.rttMs },
        peerEndpointId: connection.remoteId().toString(),
      } satisfies EchoMeasurement
    }),
  )
