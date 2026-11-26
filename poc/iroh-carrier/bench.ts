import { Host } from '@maocode/host'
import { canonicalJson, KeyIdentities } from '@maocode/federation/identity'
import { Console, Effect } from 'effect'
import { Base64Url } from 'effect/encoding'
import { CHUNK, bindEndpoint, echoOnce } from './src/echo.ts'
import { Identities } from './src/identity.ts'

/**
 * I1's measurement run: one JSON line with everything the README quotes — binding load, did:key ↔ iroh key equality,
 * a signature both key systems accept, the loopback echo and the process footprint. Runs under Node and under Bun.
 *
 * `node poc/iroh-carrier/bench.ts` · `bun poc/iroh-carrier/bench.ts`
 */

/** A fixed 32-byte seed standing in for the installation's stored one, so a rerun reports the same endpoint id. */
const seed = Uint8Array.from({ length: 32 }, (_, index) => (index * 7 + 3) % 256)

/** 16 × 64 KiB = 1 MiB, the payload the plan asks for, framed as 16 messages. */
const CHUNKS = 16

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const sameBytes = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index])

const program = Effect.gen(function* () {
  const host = yield* Host
  const rssBefore = (yield* host.memory).rss
  const loadStarted = performance.now()
  const native = yield* Effect.tryPromise({
    try: () => import('./src/native.ts'),
    catch: cause => new Error(`the binding module did not load: ${String(cause)}`),
  })
  const loadMillis = Number((performance.now() - loadStarted).toFixed(2))
  const rssAfterLoad = (yield* host.memory).rss
  const iroh = yield* Effect.promise(() => native.loadIroh())
  // What the plugin emits for a target with no prebuild (Intel Macs): the carrier is absent, and the ladder skips it.
  if (iroh === undefined) return yield* Effect.fail(new Error('this platform has no @number0/iroh prebuild, so the iroh carrier is skipped'))
  const identity = yield* Identities.fromSeed(seed)
  const endpointId = Identities.endpointIdOfSeed(iroh, seed)
  const didPublic = Identities.publicKeyOfDid(identity)
  // One key, two systems: iroh signs, the did:key's verifier accepts. Anything else and the plan's §7.2 claim is wrong.
  const payload = { spike: 'iroh-carrier', platform: `${host.platform}-${host.arch}` }
  const signed = iroh.SecretKey.fromBytes(Array.from(seed)).sign(Array.from(new TextEncoder().encode(canonicalJson(payload))))
  const identities = yield* KeyIdentities
  const signatureAccepted = yield* identities.verify({ did: identity.did, payload, signature: Base64Url.encode(Uint8Array.from(signed.toBytes())) })
  const measured = yield* echoOnce({ chunks: CHUNKS, seed })
  const memory = yield* host.memory
  // Two endpoints bound and idle: what holding a session open costs before any command travels.
  const idleRss = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* bindEndpoint(iroh, {})
      yield* bindEndpoint(iroh, {})
      return (yield* host.memory).rss
    }),
  )
  yield* Console.log(
    JSON.stringify({
      runtime: 'Bun' in globalThis ? 'bun' : `node ${host.nodeVersion ?? '?'}`,
      platform: `${host.platform}-${host.arch}`,
      loadMillis,
      did: identity.did,
      endpointId: hex(endpointId),
      endpointIdEqualsDidKey: sameBytes(endpointId, didPublic),
      signatureAccepted,
      bindMillis: measured.bindMillis,
      connectMillis: measured.connectMillis,
      echoMillis: measured.echoMillis,
      messages: measured.messages,
      bytesPerMessage: CHUNK,
      echoedBytes: measured.echoedBytes,
      mibPerSecond: Number((measured.echoedBytes / 1024 / 1024 / (measured.echoMillis / 1000)).toFixed(1)),
      path: measured.path,
      peerEndpointId: measured.peerEndpointId,
      rssBeforeBytes: rssBefore,
      rssAfterLoadBytes: rssAfterLoad,
      rssAfterEchoBytes: memory.rss,
      rssTwoEndpointsBytes: idleRss,
      loadRssDeltaBytes: rssAfterLoad - rssBefore,
      echoRssDeltaBytes: memory.rss - rssAfterLoad,
    }),
  )
})

Effect.scoped(program).pipe(
  Effect.provide(Identities.layer),
  Effect.catch(error =>
    Console.error(`bench failed: ${error instanceof Error ? error.message : String(error)}`).pipe(
      Effect.andThen(Effect.flatMap(Host, host => host.setExitCode(1))),
    ),
  ),
  Effect.runPromise,
)
