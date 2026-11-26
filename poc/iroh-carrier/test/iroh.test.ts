import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { canonicalJson, KeyIdentities } from '@maocode/federation/identity'
import { Base64Url } from 'effect/encoding'
import { CHUNK, echoOnce, loadBinding } from '../src/echo.ts'
import { Identities } from '../src/identity.ts'

/**
 * The I1 spike's checks: the binding loads on this platform, the endpoint key is our Ed25519 installation key, a signature
 * crosses the two systems, and a 1 MiB echo completes on loopback without a relay. A platform with no prebuilt binding
 * (Intel Macs, plan §10.7) skips instead, so the repository's tests never assume iroh exists.
 */

const seed = Uint8Array.from({ length: 32 }, (_, index) => (index * 7 + 3) % 256)

/** The binding, or a failure naming the platform that has no build for it. */
const loaded = await Effect.runPromise(Effect.exit(loadBinding))
const iroh = Exit.isSuccess(loaded) ? loaded.value : undefined
const absent = iroh === undefined ? 'this platform has no @number0/iroh prebuild, so the carrier is skipped there' : false

/** The binding this platform has; only reachable inside `skipIf(absent)`, where it exists. */
const binding = () => {
  if (iroh === undefined) throw new Error('no @number0/iroh binding on this platform')
  return iroh
}

const sameBytes = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index])

describe.skipIf(absent)('@number0/iroh on this platform', () => {
  it.effect('the endpoint id is the Ed25519 key our did:key embeds', () =>
    Effect.gen(function* () {
      const identity = yield* Identities.fromSeed(seed)
      const endpointId = Identities.endpointIdOfSeed(binding(), seed)
      // The plan's §7.2 claim: one key, two encodings, so the endpoint is the installation and there is no second key system.
      assert.isTrue(sameBytes(endpointId, Identities.publicKeyOfDid(identity)))
      assert.match(identity.did, /^did:key:z/)
    }).pipe(Effect.provide(Identities.layer)),
  )

  it.effect('a signature iroh makes verifies as the did:key', () =>
    Effect.gen(function* () {
      const identity = yield* Identities.fromSeed(seed)
      const identities = yield* KeyIdentities
      const payload = { spike: 'iroh-carrier', check: 'cross-signature' }
      const signed = binding()
        .SecretKey.fromBytes(Array.from(seed))
        .sign(Array.from(new TextEncoder().encode(canonicalJson(payload))))
      const signature = Base64Url.encode(Uint8Array.from(signed.toBytes()))
      assert.isTrue(yield* identities.verify({ did: identity.did, payload, signature }))
      // A verifier that accepted everything would pass the check above: the same bytes must fail on another payload.
      assert.isFalse(yield* identities.verify({ did: identity.did, payload: { ...payload, check: 'other' }, signature }))
    }).pipe(Effect.provide(Identities.layer)),
  )

  it.live(
    'two loopback endpoints echo 1 MiB with no relay',
    () =>
      Effect.gen(function* () {
        const measured = yield* echoOnce({ chunks: 16 })
        assert.strictEqual(measured.messages, 16)
        assert.strictEqual(measured.echoedBytes, 16 * CHUNK)
        // Offline by construction: a selected relay path would mean `applyMinimal` + `relayMode(disabled)` leaked.
        assert.isDefined(measured.path)
        assert.isTrue(measured.path?.isIp)
        assert.isFalse(measured.path?.isRelay)
      }),
    // A QUIC bind plus a 1 MiB echo, on a machine running many workspaces: the 2 s default is not this test's budget.
    { timeout: 20_000 },
  )
})
