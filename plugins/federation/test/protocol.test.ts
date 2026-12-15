import { assert, describe, it } from '@effect/vitest'
import type { Participant } from '@notrecode/kernel/invocation'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { capabilitiesAccept, capabilitiesGrant } from '../src/contracts.ts'
import { ParticipantWire } from '../src/participant.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { RequestWire, FederationProtocol } from '../src/wire.ts'
import { as, requestPayload, startInstallation, text } from './harness.ts'

const allOperations = ['messages.send', 'messages.list', 'messages.watch'] as const

/** A (served in `aProtocol`) shares a thread with B's bob. */
const shared = (aProtocol?: { readonly min: number; readonly max: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-federation-protocol-' })
    const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), protocol: aProtocol })
    const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
    const bob = yield* b.participant('bob')
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'versions' })
    const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
    const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
    yield* b.kernel.invoke(capabilitiesAccept, invitation)

    return { a, b, bob, resource, invitation, signer: yield* b.signer('bob') }
  })

/** One signed `messages.list` with a chosen range beside the signature (`undefined`: a version-1 sender). */
const listWith = (setup: Effect.Success<ReturnType<typeof shared>>, protocol: { readonly min: number; readonly max: number } | undefined) =>
  Effect.gen(function* () {
    const payload = RequestWire.encode(
      requestPayload({
        operation: 'messages.list',
        input: { thread: setup.resource },
        participant: setup.bob,
        capability: setup.invitation.capability,
        audience: setup.a.did,
      }),
    )
    const signature = yield* setup.signer.sign(payload)
    const client = yield* HttpClient.HttpClient
    const body = protocol === undefined ? { payload, signature } : { payload, signature, protocol }
    const response = yield* client.execute(HttpClientRequest.post(`${setup.a.url}/federation/call`).pipe(HttpClientRequest.bodyJsonUnsafe(body)))

    return { status: response.status, version: response.headers[FederationProtocol.header], json: JSON.stringify(yield* response.json) }
  }).pipe(Effect.orDie)

describe('federation participant wire mapping', () => {
  it('keeps the whole delegation chain, stamping every hop with the sending installation', () => {
    const chain = {
      id: 'agent:auditor',
      kind: 'agent',
      onBehalfOf: { id: 'delegation:t', kind: 'automation', onBehalfOf: { id: 'did:key:alice', kind: 'human' } },
    } satisfies Participant
    assert.deepStrictEqual(ParticipantWire.fromWire(ParticipantWire.toWire(chain, 'did:b')), {
      id: 'agent:auditor',
      kind: 'agent',
      installation: 'did:b',
      onBehalfOf: {
        id: 'delegation:t',
        kind: 'automation',
        installation: 'did:b',
        onBehalfOf: { id: 'did:key:alice', kind: 'human', installation: 'did:b' },
      },
    })
  })

  it('drops a hop another installation vouches for, so the wire never claims one', () => {
    const crosses = {
      id: 'did:key:b-agent',
      kind: 'agent',
      installation: 'did:key:b',
      onBehalfOf: { id: 'did:key:alice', kind: 'human', installation: 'did:key:a' },
    } satisfies Participant
    assert.deepStrictEqual(ParticipantWire.toWire(crosses, 'did:key:b'), { id: 'did:key:b-agent', kind: 'agent', installation: 'did:key:b' })
  })
})

describe('federation envelope versions', () => {
  it.live('a host answers in the highest common version, accepts a version-1 sender, and refuses a range it lacks with a hint', () =>
    Effect.gen(function* () {
      const setup = yield* shared()
      assert.deepInclude(yield* listWith(setup, { min: 1, max: 2 }), { status: 200, version: '2' })
      assert.deepInclude(yield* listWith(setup, undefined), { status: 200, version: '1' }, 'a sender from before negotiation still works')
      const ahead = yield* listWith(setup, { min: 3, max: 4 })
      assert.strictEqual(ahead.status, 400)
      assert.include(ahead.json, 'no federation envelope version in common')
      assert.include(ahead.json, 'Upgrade the installation you are calling')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )

  it.live('mixed versions: B (1–2) calls an A that serves only 1; a range above A refuses with the hint to upgrade A', () =>
    Effect.gen(function* () {
      const setup = yield* shared({ min: 1, max: 1 })
      const sent = yield* setup.b.kernel.invoke(messagesSend, { thread: setup.resource, parts: [text('from a newer peer')] }).pipe(as(setup.bob))
      assert.strictEqual(sent.seq, 1)
      assert.strictEqual((yield* setup.b.kernel.invoke(messagesList, { thread: setup.resource }).pipe(as(setup.bob))).messages.length, 1)
      assert.deepInclude(yield* listWith(setup, { min: 1, max: 2 }), { status: 200, version: '1' })
      assert.include((yield* listWith(setup, { min: 2, max: 2 })).json, 'Upgrade the installation you are calling')
    }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
  )
})
