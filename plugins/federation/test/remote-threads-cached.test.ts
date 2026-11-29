import { assert, describe, it } from '@effect/vitest'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { Effect, Exit, FileSystem, Path, Scope, Tracer } from 'effect'
import { Invitation, capabilitiesAccept, capabilitiesGrant, remoteThreadsCached } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { as, overTheWire, startInstallation } from './harness.ts'

/** Captures the spans the effect under it opens, so a case can count the peer calls a read made. */
const recordingTracer = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    },
  })
  return { spans, tracer }
}

/** The `federation peer request` spans of one case: one per outgoing peer call. */
const peerRequests = (spans: ReadonlyArray<Tracer.NativeSpan>) => spans.filter(span => span.name === 'federation peer request')

/** A pair where B's bob holds a `messages.list` grant on one of A's threads and has listed it once, filling B's cache. */
const startPairWithThread = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-remote-cached-pair-' })
  const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
  const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
  const bob = yield* b.participant('bob')
  const created = yield* a.kernel.invoke(threadsCreate, { title: 'cached for bob' })
  const resource = ResourceIds.of({ owner: a.did, thread: created.id })
  const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 600_000 })
  yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
  const listed = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
  assert.deepStrictEqual(
    listed.threads.map(row => row.id),
    [resource],
  )
  return { a, b, bob, resource }
})

describe.concurrent('federation: cached shared threads are readable without a network call', () => {
  it.live(
    "answers from B's cache with the title and fetch time, once A is gone, with no peer call",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-remote-cached-' })
        const aScope = yield* Scope.make()
        // A closes before the cached read: the answer must come from B's own row, never from the owner.
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') }).pipe(Effect.provideService(Scope.Scope, aScope))
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        const bob = yield* b.participant('bob')
        const created = yield* a.kernel.invoke(threadsCreate, { title: 'cached design notes' })
        const resource = ResourceIds.of({ owner: a.did, thread: created.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 600_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const listed = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          listed.threads.map(row => row.id),
          [resource],
        )
        yield* Scope.close(aScope, Exit.void)

        const { spans, tracer } = recordingTracer()
        const rows = yield* b.kernel.invoke(remoteThreadsCached, {}).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))

        assert.strictEqual(rows.length, 1)
        const row = rows[0]
        assert.strictEqual(row?.resource, resource)
        assert.strictEqual(row?.title, 'cached design notes')
        assert.strictEqual(row?.owner, a.did, 'the owner comes from the resource id, not from a live answer')
        assert.isNumber(row?.fetchedAt)
        assert.deepStrictEqual(Object.keys(row ?? {}).sort(), ['fetchedAt', 'owner', 'resource', 'title'], 'a title only, never messages')
        assert.strictEqual(peerRequests(spans).length, 0, 'the cached read makes no peer request')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, one loopback list, then shutdown
  )

  it.live(
    "answers with the same fetchedAt twice, and only the caller's own grantee sees the row",
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPairWithThread
        const bob = yield* b.participant('bob')
        const carol = yield* b.participant('carol')
        const { spans, tracer } = recordingTracer()
        const first = yield* b.kernel.invoke(remoteThreadsCached, {}).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))
        const second = yield* b.kernel.invoke(remoteThreadsCached, {}).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))
        assert.strictEqual(first.length, 1)
        assert.strictEqual(second[0]?.fetchedAt, first[0]?.fetchedAt, 'a read never refreshes the row')
        assert.strictEqual(peerRequests(spans).length, 0, 'two cached reads, no peer request')
        const forCarol = yield* b.kernel.invoke(remoteThreadsCached, {}).pipe(as(carol))
        assert.deepStrictEqual(forCarol, [], 'another participant key on B holds no capability')
        assert.strictEqual((yield* a.kernel.invoke(threadsList, {})).threads.length, 1, 'the owner still holds its own thread')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations and one loopback list
  )
})
