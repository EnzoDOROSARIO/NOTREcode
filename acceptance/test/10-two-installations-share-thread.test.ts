import { assert, describe, it } from '@effect/vitest'
import { capabilitiesAccept, capabilitiesGrant, capabilitiesRevoke, Invitation, ResourceIds, resourcesResolve } from '@maocode/federation/contracts'
import { startInstallation } from '@maocode/federation/node'
import { type Invocation, withInvocation } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { messagesList, messagesSend, messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { Context, Deferred, Effect, Fiber, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { platform } from './support/installation.ts'

const federated = ['messages.send', 'messages.list', 'messages.watch'] as const

const as = (participant: Invocation['participant']) => withInvocation({ participant, scope: {}, correlationId: `acceptance-${participant.id.slice(-6)}` })

const text = (value: string) => ({ _tag: 'Text' as const, text: value })

/** Rows in one installation's own database file, read through a separate connection. */
const messageRows = (filename: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(node({ filename }))
    const sql = Context.get(context, SqlClient.SqlClient)
    return yield* sql<{ readonly thread_id: string; readonly seq: number }>`SELECT thread_id, seq FROM messages ORDER BY seq`
  }).pipe(Effect.scoped)

describe('criterion 10 (spike): two installations share one thread without merging databases', () => {
  it.live(
    'alice on installation A invites bob on installation B: both post and read one thread over signed HTTP; only A stores it; revocation cuts B off',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-acceptance-federation-' })
        // Each installation: its own SQLite file, Ed25519 key, loopback HTTP port and kernel.
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        assert.notStrictEqual(a.did, b.did)
        assert.notStrictEqual(a.url, b.url)
        const alice = yield* a.participant('alice')
        const bob = yield* b.participant('bob')

        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'cross-installation design review' }).pipe(as(alice))
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        // The invitation travels out of band as JSON (a link, a chat message).
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: [...federated], ttlMs: 60_000 })
        const handedOver = yield* Schema.decodeUnknownEffect(Invitation)(JSON.parse(JSON.stringify(yield* Schema.encodeEffect(Invitation)(invitation))))
        yield* b.kernel.invoke(capabilitiesAccept, handedOver)
        assert.strictEqual((yield* b.kernel.invoke(resourcesResolve, { resource }))._tag, 'Remote')

        // Bob follows the thread live from his own installation, by its owner-keyed id.
        const subscribed = yield* Deferred.make<void>()
        const watch = yield* Effect.forkScoped(
          b.kernel.stream(messagesWatch, { thread: resource }).pipe(
            Stream.tap(event => (event._tag === 'Snapshot' ? Deferred.succeed(subscribed, undefined) : Effect.void)),
            Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
            Stream.take(2),
            Stream.runCollect,
            as(bob),
          ),
        )
        yield* Deferred.await(subscribed)
        const fromAlice = yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [text('the schema needs a version field')] }).pipe(as(alice))
        const fromBob = yield* b.kernel.invoke(messagesSend, { thread: resource, parts: [text('agreed, I will add it')] }).pipe(as(bob))
        assert.deepStrictEqual([fromAlice.seq, fromBob.seq], [1, 2], 'A, the single writer, assigns seq for both')
        assert.deepStrictEqual([fromBob.author.id, fromBob.author.installation], [bob.id, b.did], 'provenance names bob and his installation')
        const live = yield* Fiber.join(watch).pipe(Effect.timeout('10 seconds'))
        assert.deepStrictEqual(
          live.map(message => message.author.id),
          [alice.id, bob.id],
        )

        const readByA = yield* a.kernel.invoke(messagesList, { thread: resource }).pipe(as(alice))
        const readByB = yield* b.kernel.invoke(messagesList, { thread: resource }).pipe(as(bob))
        assert.deepStrictEqual(readByB, readByA, 'one thread, the same view from both installations')

        // No merge: the messages exist only in A's file.
        assert.deepStrictEqual(
          (yield* messageRows(a.databasePath)).map(row => row.seq),
          [1, 2],
        )
        assert.deepStrictEqual(yield* messageRows(b.databasePath), [])

        yield* a.kernel.invoke(capabilitiesRevoke, { resource, capabilityId: invitation.capability.capability.id })
        const denied = yield* Effect.flip(b.kernel.invoke(messagesSend, { thread: resource, parts: [text('one more thing')] }).pipe(as(bob)))
        assert.include(JSON.stringify(denied), 'capability', 'the owner revoked bob; the host refuses his next call')
        assert.lengthOf(yield* messageRows(a.databasePath), 2)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two installations with real SQLite files and loopback HTTP servers.
    15_000,
  )
})
