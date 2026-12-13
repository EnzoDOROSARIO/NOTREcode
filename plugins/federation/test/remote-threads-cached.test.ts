import { assert, describe, it } from '@effect/vitest'
import { threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Clock, Effect, Exit, FileSystem, Path, Scope, Tracer } from 'effect'
import {
  Invitation,
  SignedRevocation,
  capabilitiesAccept,
  capabilitiesGrant,
  remoteThreadsCached,
  remoteThreadsRecord,
  revocationsAccept,
} from '../src/contracts.ts'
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
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-remote-cached-pair-' })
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
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-remote-cached-' })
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
        assert.deepStrictEqual(Object.keys(row ?? {}).sort(), ['fetchedAt', 'owner', 'resource', 'run', 'team', 'title'], 'a title only, never messages')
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

/**
 * A feed row is a cache row: `team.feed` records what it showed here, so the same read that answers with an owner
 * unreachable also answers with the run a teammate reported, and nothing asks a peer again.
 */
const startPairWithGrant = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-feed-cache-pair-' })
  const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
  const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
  const bob = yield* b.participant('bob')
  const created = yield* a.kernel.invoke(threadsCreate, { title: 'the design of the feed' })
  const resource = ResourceIds.of({ owner: a.did, thread: created.id })
  const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 600_000 })
  yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

  return { a, b, bob, resource }
})

describe.concurrent('federation: a feed row lives in the shared-thread cache', () => {
  it.live(
    'answers a recorded feed row with its run and its team once every peer is gone, with no peer call',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-feed-cache-gone-' })
        const aScope = yield* Scope.make()
        // A closes after the feed and before the read: the row must come from B's cache, never from the owner.
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') }).pipe(Effect.provideService(Scope.Scope, aScope))
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        const bob = yield* b.participant('bob')
        const carol = yield* b.participant('carol')
        const created = yield* a.kernel.invoke(threadsCreate, { title: 'the design of the feed' })
        const resource = ResourceIds.of({ owner: a.did, thread: created.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 600_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const recorded = yield* b.kernel
          .invoke(remoteThreadsRecord, {
            team: 'team-design',
            rows: [{ resource, title: 'the design of the feed', run: { id: 'run-1', status: 'running' } }],
          })
          .pipe(as(bob))
        assert.strictEqual(recorded.recorded, 1)
        yield* Scope.close(aScope, Exit.void)

        const { spans, tracer } = recordingTracer()
        const rows = yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-design' }).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))

        assert.strictEqual(rows.length, 1)
        const row = rows[0]
        assert.strictEqual(row?.resource, resource)
        assert.strictEqual(row?.title, 'the design of the feed')
        assert.strictEqual(row?.owner, a.did, 'the owner still comes from the resource id')
        assert.strictEqual(row?.team, 'team-design')
        assert.deepStrictEqual(row?.run, { id: 'run-1', status: 'running' }, 'the run a teammate reported, nothing else')
        assert.strictEqual(peerRequests(spans).length, 0, 'a cached feed row is read with no peer request')
        assert.deepStrictEqual(yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-other' }).pipe(as(bob)), [], 'another team is another row')
        assert.deepStrictEqual(yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-design' }).pipe(as(carol)), [], 'and another participant holds none')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, one record, then shutdown
  )

  it.live(
    'keeps the shared title beside the run a feed recorded, and never hides the thread from threads.list',
    () =>
      Effect.gen(function* () {
        const { a, b, bob, resource } = yield* startPairWithGrant
        // No list yet: the feed's row is the only one B holds, so it carries a title and nothing else.
        yield* b.kernel
          .invoke(remoteThreadsRecord, { team: 'team-design', rows: [{ resource, title: 'the design of the feed', run: { id: 'run-2', status: 'queued' } }] })
          .pipe(as(bob))
        const listed = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          listed.threads.map(row => row.id),
          [resource],
          'a feed row does not stand in for the thread the owner still shares',
        )
        const rows = yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-design' }).pipe(as(bob))
        assert.strictEqual(rows[0]?.title, 'the design of the feed')
        assert.strictEqual(rows[0]?.owner, a.did)
        assert.deepStrictEqual(rows[0]?.run, { id: 'run-2', status: 'queued' }, 'a refresh keeps the run a feed recorded')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, one list over the loopback
  )

  it.live(
    "replaces one team's rows whole, so a thread the feed no longer shows leaves the cache",
    () =>
      Effect.gen(function* () {
        const { b, bob, resource } = yield* startPairWithGrant
        yield* b.kernel.invoke(remoteThreadsRecord, { team: 'team-design', rows: [{ resource, title: 'the design of the feed', run: null }] }).pipe(as(bob))
        assert.strictEqual((yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-design' }).pipe(as(bob))).length, 1)
        const emptied = yield* b.kernel.invoke(remoteThreadsRecord, { team: 'team-design', rows: [] }).pipe(as(bob))
        assert.strictEqual(emptied.recorded, 0)
        assert.deepStrictEqual(
          yield* b.kernel.invoke(remoteThreadsCached, { team: 'team-design' }).pipe(as(bob)),
          [],
          'a thread that left the feed is not served from the cache either',
        )
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations and one record
  )
})

/**
 * What a check may dial is decided by the grants this installation accepted, not by whatever a feed happened to list:
 * telling the threads apart here is telling apart "this installation may ask about it" from "someone said it exists".
 */
const startProbeFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-probe-targets-' })
  const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
  const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
  const bob = yield* b.participant('bob')
  const carol = yield* b.participant('carol')
  const threadOn = (title: string) => Effect.map(a.kernel.invoke(threadsCreate, { title }), created => ResourceIds.of({ owner: a.did, thread: created.id }))
  /** One invitation, granted on A and accepted on B, where the grantee's own key lives. */
  const share = (options: { readonly resource: string; readonly grantee: string }) =>
    Effect.gen(function* () {
      const invitation = yield* a.kernel.invoke(capabilitiesGrant, {
        resource: options.resource,
        grantee: options.grantee,
        operations: ['messages.list'],
        ttlMs: 600_000,
      })
      yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))

      return invitation
    })
  // Accepted here and never listed: nothing but the grant itself says B may ask A about it.
  const unlisted = yield* threadOn('never listed here')
  yield* share({ resource: unlisted, grantee: bob.id })
  // Accepted here and named by a team feed: the grant makes it a target, the feed only lends it a title and a run.
  const listed = yield* threadOn('the design of the feed')
  yield* share({ resource: listed, grantee: bob.id })
  // A feed row with no grant behind it: a teammate's listing is not permission.
  const feedOnly = yield* threadOn('a teammate only listed this one')
  yield* b.kernel
    .invoke(remoteThreadsRecord, {
      team: 'team-design',
      rows: [
        { resource: listed, title: 'the design of the feed', run: { id: 'run-feed', status: 'running' } },
        { resource: feedOnly, title: 'a teammate only listed this one', run: null },
      ],
    })
    .pipe(as(bob))
  // Accepted here, then revoked by the owner: a revocation B holds still forbids the target.
  const revoked = yield* threadOn('A revoked the grant on this one')
  const revokedInvitation = yield* share({ resource: revoked, grantee: bob.id })
  const revokedAt = yield* Clock.currentTimeMillis
  const revocation = { resource: revoked, capabilityId: revokedInvitation.capability.capability.id, revokedAt }
  yield* b.kernel.invoke(revocationsAccept, overTheWire(SignedRevocation, { revocation, signature: yield* a.identity.sign(revocation) }))
  // Another participant key on B: its grants are never bob's to dial.
  const carols = yield* threadOn("carol's thread, never bob's")
  yield* share({ resource: carols, grantee: carol.id })

  return { a, b, bob, carol, unlisted, listed, feedOnly, revoked, carols }
})

describe.concurrent('federation: probe targets are the grants, not the feed', () => {
  it.live(
    "enumerates this signer's live thread grants, one row each, with no peer call",
    () =>
      Effect.gen(function* () {
        const { a, b, bob, unlisted, listed, feedOnly, revoked, carols } = yield* startProbeFixture
        const { spans, tracer } = recordingTracer()
        const rows = yield* b.kernel.invoke(remoteThreadsCached, { probeTargets: true }).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))

        assert.deepStrictEqual(rows.map(row => row.resource).sort(), [unlisted, listed].sort(), 'a grant accepted here, and only that, is a target')
        const byResource = new Map(rows.map(row => [row.resource, row]))

        const unlistedRow = byResource.get(unlisted)
        assert.strictEqual(unlistedRow?.title, unlisted, 'a target no answer cached yet is named by its resource id')
        assert.strictEqual(unlistedRow?.owner, a.did)
        assert.isNull(unlistedRow?.run, 'no feed reported a run here')
        assert.isNull(unlistedRow?.team, 'no team feed listed it')
        assert.isNumber(unlistedRow?.fetchedAt)
        assert.strictEqual(unlistedRow?.host, a.did, 'the current signed host is a did, never a url or a token')
        assert.notInclude(JSON.stringify(unlistedRow), a.url, 'a target carries no address to dial')

        const listedRow = byResource.get(listed)
        assert.strictEqual(listedRow?.title, 'the design of the feed', 'the cached title is kept')
        assert.strictEqual(listedRow?.team, 'team-design', 'a matching cache row lends its team')
        assert.deepStrictEqual(listedRow?.run, { id: 'run-feed', status: 'running' }, 'and the run a teammate reported')
        assert.strictEqual(listedRow?.host, a.did)

        assert.notInclude(
          rows.map(row => row.resource),
          feedOnly,
          'a feed row alone conveys no permission',
        )
        assert.notInclude(
          rows.map(row => row.resource),
          revoked,
          'a revocation this installation holds still forbids a target',
        )
        assert.notInclude(
          rows.map(row => row.resource),
          carols,
          "another participant's grant is not this signer's",
        )
        assert.strictEqual(peerRequests(spans).length, 0, 'the targets come from grants already here, never from a peer call')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, no round trip: the answer is local
  )

  it.live(
    'answers the ordinary cached rows for the default input, unchanged',
    () =>
      Effect.gen(function* () {
        const { a, b, bob, listed, feedOnly } = yield* startProbeFixture
        const { spans, tracer } = recordingTracer()
        const ordinary = yield* b.kernel.invoke(remoteThreadsCached, {}).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))
        const off = yield* b.kernel.invoke(remoteThreadsCached, { probeTargets: false }).pipe(as(bob), Effect.provideService(Tracer.Tracer, tracer))

        assert.deepStrictEqual(off, ordinary, 'the mode is off unless a caller asks for it')
        assert.deepStrictEqual(ordinary.map(row => row.resource).sort(), [feedOnly, listed].sort(), 'the cache alone, as before')
        for (const row of ordinary) {
          assert.deepStrictEqual(Object.keys(row).sort(), ['fetchedAt', 'owner', 'resource', 'run', 'team', 'title'], 'the ordinary row gains no field')
          assert.strictEqual(row.owner, a.did)
        }
        assert.strictEqual(peerRequests(spans).length, 0, 'two cached reads, no peer request')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, no round trip: the answer is local
  )
})
