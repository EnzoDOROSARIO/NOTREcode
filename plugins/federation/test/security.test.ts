import { assert, describe, it } from '@effect/vitest'
import { WireError } from '@notrecode/kernel/errors'
import { Clock, Effect, Schema } from 'effect'
import type { Capability, SignedCapability } from '../src/contracts.ts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { capabilitiesAccept, capabilitiesGrant } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { RequestWire } from '../src/wire.ts'
import { type Installation, messageCounts, postEnvelope, postSigned, requestPayload, startPair, text } from './harness.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

const allOperations = ['messages.send', 'messages.list', 'messages.watch'] as const

const decodeWireError = (json: unknown) => Schema.decodeUnknownSync(WireError)(json)

const deniedReason = (response: { readonly status: number; readonly json: unknown }): string => {
  assert.strictEqual(response.status, 403)
  const error = decodeWireError(response.json)
  assert.strictEqual(error._tag, 'OperationDenied')
  return error._tag === 'OperationDenied' ? error.reason : ''
}

/** One granted thread on A, with B's bob holding the invitation and its key. */
const setup = Effect.gen(function* () {
  const { a, b, pathOf } = yield* startPair
  const bob = yield* b.participant('bob')
  const thread = yield* a.kernel.invoke(threadsCreate, { title: 'raw calls' })
  const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
  const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
  yield* b.kernel.invoke(capabilitiesAccept, invitation)
  const signer = yield* b.signer('bob')

  return { a, b, pathOf, bob, thread, resource, invitation, signer }
})

const capabilityFor = (
  installation: Installation,
  options: {
    readonly resource: string
    readonly grantee: string
    readonly operations: ReadonlyArray<Capability['operations'][number]>
    readonly expiresAt: number
  },
): Effect.Effect<SignedCapability> =>
  Effect.gen(function* () {
    const capability: Capability = {
      id: WallClock.randomId(),
      resource: options.resource,
      issuer: installation.did,
      grantee: options.grantee,
      operations: [...options.operations],
      expiresAt: options.expiresAt,
    }
    return { capability, signature: yield* installation.identity.sign(capability) }
  })

describe.concurrent('federation request envelope: signature, audience, freshness, replay, capability', () => {
  it.live('a correctly signed request from B is accepted with B participant provenance', () =>
    Effect.gen(function* () {
      const { a, b, bob, resource, invitation, signer } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('raw signed')] },
          participant: bob,
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.strictEqual(response.status, 200)
      const message = Schema.decodeUnknownSync(Schema.toCodecJson(messagesSend.output))(response.json)
      assert.deepStrictEqual([message.seq, message.author.id, message.author.installation], [1, bob.id, b.did])
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a request for another audience is refused', () =>
    Effect.gen(function* () {
      const { a, b, bob, resource, invitation, signer } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('wrong audience')] },
          participant: bob,
          capability: invitation.capability,
          audience: b.did,
        }),
        signer,
      })
      assert.include(deniedReason(response), 'another installation')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a stale request is refused, and a reused nonce is refused even with a fresh timestamp', () =>
    Effect.gen(function* () {
      const { a, bob, resource, invitation, signer } = yield* setup
      const stale = requestPayload({
        operation: 'messages.send',
        input: { thread: resource, parts: [text('stale')] },
        participant: bob,
        capability: invitation.capability,
        audience: a.did,
        issuedAt: (yield* Clock.currentTimeMillis) - 10 * 60_000,
      })
      assert.include(deniedReason(yield* postSigned({ url: a.url, path: '/federation/call', payload: stale, signer })), 'freshness window')

      const nonce = WallClock.randomId()
      const now = yield* Clock.currentTimeMillis
      const fresh = () =>
        requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('replay')] },
          participant: bob,
          capability: invitation.capability,
          audience: a.did,
          nonce,
          issuedAt: now,
        })
      assert.strictEqual((yield* postSigned({ url: a.url, path: '/federation/call', payload: fresh(), signer })).status, 200)
      assert.include(deniedReason(yield* postSigned({ url: a.url, path: '/federation/call', payload: fresh(), signer })), 'nonce')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a tampered signature is refused and writes nothing', () =>
    Effect.gen(function* () {
      const { a, bob, resource, invitation, signer, pathOf } = yield* setup
      const payload = requestPayload({
        operation: 'messages.send',
        input: { thread: resource, parts: [text('tampered')] },
        participant: bob,
        capability: invitation.capability,
        audience: a.did,
      })
      const encoded = RequestWire.encode(payload)
      const signature = yield* signer.sign(encoded)
      const tampered = `${signature.slice(0, -2)}${signature.endsWith('AA') ? 'BB' : 'AA'}`
      const response = yield* postEnvelope({ url: a.url, path: '/federation/call', body: { payload: encoded, signature: tampered } })
      assert.include(deniedReason(response), 'signature')
      assert.strictEqual(yield* messageCounts(pathOf('a')), 0)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('an expired, mis-granted or under-scoped capability is refused', () =>
    Effect.gen(function* () {
      const { a, b, bob, resource, signer } = yield* setup
      const call = (capability: SignedCapability, operation: 'messages.send' | 'messages.list' = 'messages.send') =>
        postSigned({
          url: a.url,
          path: '/federation/call',
          payload: requestPayload({
            operation,
            input: operation === 'messages.send' ? { thread: resource, parts: [text('capability check')] } : { thread: resource },
            participant: bob,
            capability,
            audience: a.did,
          }),
          signer,
        })

      const now = yield* Clock.currentTimeMillis
      const expired = yield* capabilityFor(a, { resource, grantee: bob.id, operations: ['messages.send'], expiresAt: now - 1_000 })
      assert.include(deniedReason(yield* call(expired)), 'expired')

      const mallory = yield* b.participant('mallory')
      const otherGrantee = yield* capabilityFor(a, { resource, grantee: mallory.id, operations: ['messages.send'], expiresAt: now + 60_000 })
      assert.include(deniedReason(yield* call(otherGrantee)), 'another participant')

      const readOnly = yield* capabilityFor(a, { resource, grantee: bob.id, operations: ['messages.list'], expiresAt: now + 60_000 })
      assert.include(deniedReason(yield* call(readOnly)), 'does not include messages.send')
      assert.strictEqual((yield* call(readOnly, 'messages.list')).status, 200)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a signed call naming a local thread id is refused: peers only address owner-keyed resources', () =>
    Effect.gen(function* () {
      const { a, bob, thread, invitation, signer } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: thread.id, parts: [text('local id')] },
          participant: bob,
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.include(deniedReason(response), 'owner-keyed resource id')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('the allowlist admits messages.list but refuses capabilities.grant even with the same valid signature', () =>
    Effect.gen(function* () {
      const { a, bob, resource, invitation, signer } = yield* setup
      const allowed = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: messagesList.id,
          input: { thread: resource },
          participant: bob,
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.strictEqual(allowed.status, 200)
      const blocked = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: capabilitiesGrant.id,
          input: { resource, grantee: bob.id, operations: ['messages.send'], ttlMs: 60_000 },
          participant: bob,
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.include(deniedReason(blocked), 'not federated')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a forged delegation chain from a peer is refused and writes nothing', () =>
    Effect.gen(function* () {
      const { a, bob, resource, invitation, signer, pathOf } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('forged chain')] },
          participant: { ...bob, onBehalfOf: { id: 'local', kind: 'human' } },
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.include(deniedReason(response), 'not vouched for')
      assert.strictEqual(yield* messageCounts(pathOf('a')), 0)
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a chain inside the peer installation is kept as provenance', () =>
    Effect.gen(function* () {
      const { a, b, bob, resource, invitation, signer } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('carol speaks')] },
          participant: { ...bob, onBehalfOf: { id: 'carol', kind: 'human', installation: b.did } },
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.strictEqual(response.status, 200)
      const message = Schema.decodeUnknownSync(Schema.toCodecJson(messagesSend.output))(response.json)
      assert.deepStrictEqual(message.onBehalfOf, { id: 'carol', kind: 'human', installation: b.did })
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('a peer chain whose hop names this installation is refused', () =>
    Effect.gen(function* () {
      const { a, bob, resource, invitation, signer } = yield* setup
      const response = yield* postSigned({
        url: a.url,
        path: '/federation/call',
        payload: requestPayload({
          operation: 'messages.send',
          input: { thread: resource, parts: [text('local alice speaks')] },
          participant: { ...bob, onBehalfOf: { id: 'alice', kind: 'human', installation: a.did } },
          capability: invitation.capability,
          audience: a.did,
        }),
        signer,
      })
      assert.include(deniedReason(response), 'claims this installation')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
