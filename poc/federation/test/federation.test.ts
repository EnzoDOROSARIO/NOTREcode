import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { type Participant, WireError, withInvocation } from '@maocode/kernel'
import { Context, Effect, Fiber, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import {
  capabilitiesAccept,
  capabilitiesGrant,
  capabilitiesRevoke,
  hostingExport,
  Invitation,
  messagesList,
  messagesSend,
  messagesWatch,
  resourcesAnnounce,
  resourcesResolve,
  threadsCreate,
} from '../src/contracts.ts'
import { startInstallation } from '../src/installation.ts'
import { NodeFederationLayer } from '../src/platform.ts'
import { spawnHost } from '../src/spawn-host.ts'
import { RequestPayload } from '../src/wire.ts'

const tempDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  return yield* fs.makeTempDirectoryScoped({ prefix: 'mao-federation-' })
})

const installations = (names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const directory = yield* tempDirectory
    return yield* Effect.forEach(names, name =>
      Effect.map(startInstallation({ databasePath: path.join(directory, `${name}.sqlite`) }), started => ({
        ...started,
        path: path.join(directory, `${name}.sqlite`),
      })),
    )
  })

const as = (participant: Participant) => withInvocation({ participant, scope: {}, correlationId: `test-${participant.id.slice(-6)}` })

/** Invitations travel out of band (link, chat, QR): prove they survive JSON. */
const overTheWire = (invitation: Invitation) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Invitation))(Schema.encodeSync(Schema.fromJsonString(Invitation))(invitation))

const messageRowsIn = (filename: string) =>
  Effect.gen(function* () {
    const sql = Context.get(yield* Layer.build(SqliteClient.layer({ filename, readonly: true })), SqliteClient.SqliteClient)
    return yield* sql`select resource, seq from messages order by seq`
  }).pipe(Effect.scoped, Effect.orDie)

const allOperations = ['messages.send', 'messages.list', 'messages.watch'] as const

describe.concurrent('federation: independent installations share one thread', () => {
  it.live("B's participant posts to A's thread; both see it; A is the only writer; databases are never merged", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const [a, b] = yield* installations(['a', 'b'])
        if (a === undefined || b === undefined) return assert.fail('installations did not start')
        assert.notStrictEqual(a.did, b.did)
        assert.notStrictEqual(a.url, b.url)
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')
        const { resource } = yield* a.kernel.invoke(threadsCreate, { title: 'shared', id: 'design' })
        assert.strictEqual(resource, `mao://${a.did.slice('did:key:'.length)}/thread/design`)

        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(invitation))

        const bobWatch = yield* b.kernel.stream(messagesWatch, { resource }).pipe(Stream.take(2), Stream.runCollect, as(bob), Effect.forkChild)
        yield* a.kernel.invoke(messagesSend, { resource, text: 'hi from A' }).pipe(as(alice))
        const sent = yield* b.kernel.invoke(messagesSend, { resource, text: 'hello from B' }).pipe(as(bob))
        assert.strictEqual(sent.seq, 2)
        assert.deepStrictEqual(sent.author, { id: bob.id, kind: 'human', installation: b.did })
        assert.strictEqual(sent.correlationId, `test-${bob.id.slice(-6)}`)

        const seenByA = yield* a.kernel.invoke(messagesList, { resource }).pipe(as(alice))
        const seenByB = yield* b.kernel.invoke(messagesList, { resource }).pipe(as(bob))
        assert.deepStrictEqual(seenByB, seenByA)
        assert.deepStrictEqual(
          seenByA.map(message => [message.seq, message.text]),
          [
            [1, 'hi from A'],
            [2, 'hello from B'],
          ],
        )
        const watched = yield* Fiber.join(bobWatch)
        assert.deepStrictEqual(
          watched.map(message => message.seq),
          [1, 2],
        )

        assert.deepStrictEqual((yield* b.kernel.invoke(resourcesResolve, { resource }))._tag, 'Remote')
        assert.deepStrictEqual((yield* messageRowsIn(a.path)).length, 2)
        assert.deepStrictEqual(yield* messageRowsIn(b.path), [])
      }),
    ).pipe(Effect.provide(NodeFederationLayer)),
  )

  it.live("revoking the capability makes B's next call fail with a denial; nothing is written", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const [a, b] = yield* installations(['a', 'b'])
        if (a === undefined || b === undefined) return assert.fail('installations did not start')
        const bob = yield* b.participant('bob')
        const mallory = yield* b.participant('mallory')
        const { resource } = yield* a.kernel.invoke(threadsCreate, { title: 'shared' })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.send'], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, invitation)

        yield* b.kernel.invoke(messagesSend, { resource, text: 'allowed' }).pipe(as(bob))
        const notGranted = yield* Effect.flip(b.kernel.invoke(messagesList, { resource }).pipe(as(bob)))
        assert.strictEqual(notGranted._tag, 'OperationDenied')
        assert.include(notGranted._tag === 'OperationDenied' ? notGranted.reason : '', 'does not include messages.list')
        const otherParticipant = yield* Effect.flip(b.kernel.invoke(messagesSend, { resource, text: 'x' }).pipe(as(mallory)))
        assert.strictEqual(otherParticipant._tag, 'OperationDenied')

        yield* a.kernel.invoke(capabilitiesRevoke, { resource, capabilityId: invitation.capability.capability.id })
        const denied = yield* Effect.flip(b.kernel.invoke(messagesSend, { resource, text: 'after revoke' }).pipe(as(bob)))
        assert.strictEqual(denied._tag, 'OperationDenied')
        if (denied._tag !== 'OperationDenied') return
        assert.include(denied.reason, 'revoked')
        assert.strictEqual(denied.by, `${a.did}:federation/capability`)
        assert.deepStrictEqual((yield* messageRowsIn(a.path)).length, 1)
      }),
    ).pipe(Effect.provide(NodeFederationLayer)),
  )

  it.live("moving the thread from A to C keeps the resource id and B's reference valid, live watch included", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const [a, b, c] = yield* installations(['a', 'b', 'c'])
        if (a === undefined || b === undefined || c === undefined) return assert.fail('installations did not start')
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')
        const { resource } = yield* a.kernel.invoke(threadsCreate, { title: 'portable' })
        const forBob = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, forBob)
        yield* b.kernel.invoke(messagesSend, { resource, text: 'before move' }).pipe(as(bob))
        const bobWatch = yield* b.kernel.stream(messagesWatch, { resource }).pipe(Stream.take(3), Stream.runCollect, as(bob), Effect.forkChild)

        yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })

        const afterMove = yield* b.kernel.invoke(messagesSend, { resource, text: 'after move' }).pipe(as(bob))
        assert.strictEqual(afterMove.resource, resource)
        assert.strictEqual(afterMove.seq, 2)
        const bobLocation = yield* b.kernel.invoke(resourcesResolve, { resource })
        assert.strictEqual(bobLocation._tag === 'Remote' ? bobLocation.host.record.installation : 'local', c.did)
        assert.strictEqual(bobLocation._tag === 'Remote' ? bobLocation.host.record.version : 0, 2)

        // The owner keeps its key but is no longer the writer: it is a client of C like anyone else.
        const fenced = yield* a.store.append({ resource, author: { id: alice.id, kind: 'human' }, text: 'stale write', correlationId: 'x' })
        assert.strictEqual(fenced._tag, 'Moved')
        const forAlice = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: alice.id, operations: allOperations, ttlMs: 60_000 })
        yield* a.kernel.invoke(capabilitiesAccept, forAlice)
        yield* a.kernel.invoke(messagesSend, { resource, text: 'owner via C' }).pipe(as(alice))

        const onC = yield* c.kernel.invoke(messagesList, { resource })
        assert.deepStrictEqual(
          onC.map(message => [message.seq, message.text]),
          [
            [1, 'before move'],
            [2, 'after move'],
            [3, 'owner via C'],
          ],
        )
        const watched = yield* Fiber.join(bobWatch)
        assert.deepStrictEqual(
          watched.map(message => message.seq),
          [1, 2, 3],
        )
        assert.deepStrictEqual((yield* messageRowsIn(a.path)).length, 1)
        assert.deepStrictEqual(yield* messageRowsIn(b.path), [])
        assert.deepStrictEqual((yield* messageRowsIn(c.path)).length, 3)

        // A host record not signed by the owner key cannot hijack the resource.
        const forged = { record: { resource, installation: b.did, url: b.url, version: 99, issuedAt: Date.now() }, signature: forBob.capability.signature }
        const rejected = yield* Effect.flip(b.kernel.invoke(resourcesAnnounce, forged))
        assert.strictEqual(rejected._tag, 'InvalidRecord')
      }),
    ).pipe(Effect.provide(NodeFederationLayer)),
  )

  it.live('a validly signed peer request for a non-federated operation is denied before it reaches the kernel', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const [a, b] = yield* installations(['a', 'b'])
        if (a === undefined || b === undefined) return assert.fail('installations did not start')
        const bob = yield* b.participant('bob')
        const { resource } = yield* a.kernel.invoke(threadsCreate, { title: 'shared' })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: allOperations, ttlMs: 60_000 })
        const signer = yield* b.store.identityByDid(bob.id)
        if (signer === undefined) return assert.fail('bob has no key on b')
        const payload = Schema.encodeSync(RequestPayload)({
          operation: hostingExport.id,
          input: { resource, to: { installation: b.did, url: b.url }, confirm: true },
          participant: { id: bob.id, kind: 'human', installation: b.did },
          capability: invitation.capability,
          audience: a.did,
          correlationId: 'hijack',
          nonce: 'n1',
          issuedAt: Date.now(),
        })
        const client = yield* HttpClient.HttpClient
        const response = yield* client.execute(
          HttpClientRequest.post(`${a.url}/federation/call`).pipe(HttpClientRequest.bodyJsonUnsafe({ payload, signature: yield* signer.sign(payload) })),
        )
        const error = yield* Schema.decodeUnknownEffect(WireError)(yield* response.json)
        assert.strictEqual(response.status, 403)
        assert.strictEqual(error._tag, 'OperationDenied')
        assert.include(error._tag === 'OperationDenied' ? error.reason : '', 'not federated')
        assert.strictEqual((yield* a.kernel.invoke(resourcesResolve, { resource }))._tag, 'Local')
      }),
    ).pipe(Effect.provide(NodeFederationLayer)),
  )

  it.live('works across OS processes: A runs in its own node process with its own database', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path
        const directory = yield* tempDirectory
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        const bob = yield* b.participant('bob')
        const host = yield* spawnHost({ databasePath: path.join(directory, 'a.sqlite'), grantee: bob.id })
        assert.notStrictEqual(host.pid, process.pid)
        const resource = host.invitation.capability.capability.resource
        yield* b.kernel.invoke(capabilitiesAccept, host.invitation)
        const sent = yield* b.kernel.invoke(messagesSend, { resource, text: 'across processes' }).pipe(as(bob))
        assert.strictEqual(sent.seq, 1)
        assert.deepStrictEqual((yield* messageRowsIn(path.join(directory, 'a.sqlite'))).length, 1)
        assert.deepStrictEqual(yield* messageRowsIn(path.join(directory, 'b.sqlite')), [])
      }),
    ).pipe(Effect.provide(NodeFederationLayer)),
  )
})
