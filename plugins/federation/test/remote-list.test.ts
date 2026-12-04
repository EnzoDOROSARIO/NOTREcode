import { assert, describe, it } from '@effect/vitest'
import { threadsCreate, threadsList } from '@maocode/threads/contracts'
import { Effect, Exit, FileSystem, Path, Scope } from 'effect'
import { Invitation, capabilitiesAccept, capabilitiesGrant, sharesAudit } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { mergeThreadPages, parseCursor, type ThreadPage, type ThreadRow } from '../src/remote-thread-list.ts'
import { as, overTheWire, startInstallation, startPair } from './harness.ts'

let seq = 0
const row = (options: { readonly id: string; readonly updatedAt: number; readonly archivedAt?: number | null }): ThreadRow => ({
  id: options.id,
  updatedAt: options.updatedAt,
  archivedAt: options.archivedAt ?? null,
})

const local = (threads: ReadonlyArray<ThreadRow>): ThreadPage<ThreadRow> => ({ threads, next: null, empty: [] })

/** The local store as `@maocode/threads` pages it: same keyset, ties broken by id descending. */
const localStore = (threads: ReadonlyArray<ThreadRow>) => {
  const sorted = [...threads].sort((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
  const page = (cursor: string | undefined, limit: number): ThreadPage<ThreadRow> => {
    const parsed = parseCursor(cursor)
    const remaining = sorted.filter(
      thread => parsed === undefined || thread.updatedAt < parsed.updatedAt || (thread.updatedAt === parsed.updatedAt && thread.id < parsed.id),
    )
    const rows = remaining.slice(0, limit)
    const last = rows.at(-1)
    return { threads: rows, next: remaining.length > limit && last !== undefined ? `${last.updatedAt}:${last.id}` : null, empty: [] }
  }
  return page
}

describe('mergeThreadPages', () => {
  it('interleaves three local and two remote threads into the pages a single keyset cursor produces', () => {
    seq += 1
    const remoteId = `mao://did:key:z6Mkremote${seq}/thread/shared`
    const l1 = row({ id: 'l1', updatedAt: 10 })
    const l2 = row({ id: 'l2', updatedAt: 20 })
    const l3 = row({ id: 'l3', updatedAt: 30 })
    const r1 = row({ id: remoteId, updatedAt: 15 })
    const r2 = row({ id: `mao://did:key:z6Mkremote${seq}/thread/other`, updatedAt: 25 })
    const page = localStore([l1, l2, l3])
    const remote = [r1, r2]

    const first = mergeThreadPages({ local: page(undefined, 2), remote, limit: 2, cursor: undefined, includeArchived: false })
    assert.deepStrictEqual(
      first.threads.map(thread => thread.id),
      [l3.id, r2.id],
    )
    assert.isNotNull(first.next)

    const second = mergeThreadPages({
      local: page(first.next ?? undefined, 2),
      remote,
      limit: 2,
      cursor: first.next ?? undefined,
      includeArchived: false,
    })
    assert.deepStrictEqual(
      second.threads.map(thread => thread.id),
      [l2.id, r1.id],
    )
    assert.isNotNull(second.next)

    const third = mergeThreadPages({
      local: page(second.next ?? undefined, 2),
      remote,
      limit: 2,
      cursor: second.next ?? undefined,
      includeArchived: false,
    })
    assert.deepStrictEqual(
      third.threads.map(thread => thread.id),
      [l1.id],
    )
    assert.isNull(third.next, 'the last page says there is none')
  })

  it('parses a cursor whose id is an owner-keyed mao:// resource, splitting at the first colon only', () => {
    const resource = 'mao://did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH/thread/design-1'
    assert.deepStrictEqual(parseCursor(`42:${resource}`), { updatedAt: 42, id: resource })
    assert.isUndefined(parseCursor(undefined))
    assert.isUndefined(parseCursor('not-a-cursor'))
    assert.isUndefined(parseCursor(':missing-time'))

    const before = row({ id: resource, updatedAt: 41 })
    const after = row({ id: 'local-1', updatedAt: 40 })
    const page = mergeThreadPages({
      local: local([after]),
      remote: [before],
      limit: 50,
      cursor: `42:${resource}`,
      includeArchived: false,
    })
    assert.deepStrictEqual(
      page.threads.map(thread => thread.id),
      [resource, after.id].sort((left, right) => (left < right ? 1 : -1)),
      'a row older than the cursor stays, a row at the cursor is already seen',
    )
    assert.isFalse(
      page.threads.some(thread => thread.updatedAt === 42 && thread.id > resource),
      'nothing newer than the cursor',
    )
  })

  it('hides an archived remote thread unless the caller asks for archived ones', () => {
    const live = row({ id: 'mao://did:key:z6Mk/thread/live', updatedAt: 5 })
    const archived = row({ id: 'mao://did:key:z6Mk/thread/archived', updatedAt: 6, archivedAt: 7 })
    const hidden = mergeThreadPages({ local: local([]), remote: [archived, live], limit: 50, cursor: undefined, includeArchived: false })
    assert.deepStrictEqual(
      hidden.threads.map(thread => thread.id),
      [live.id],
    )
    const shown = mergeThreadPages({ local: local([]), remote: [archived, live], limit: 50, cursor: undefined, includeArchived: true })
    assert.deepStrictEqual(
      shown.threads.map(thread => thread.id),
      [archived.id, live.id],
    )
  })

  it('keeps the local page alone when no remote thread is held', () => {
    const l1 = row({ id: 'l1', updatedAt: 10 })
    const page = mergeThreadPages({ local: { threads: [l1], next: '10:l1', empty: [] }, remote: [], limit: 2, cursor: undefined, includeArchived: false })
    assert.deepStrictEqual(
      page.threads.map(thread => thread.id),
      [l1.id],
    )
    assert.strictEqual(page.next, '10:l1')
  })
})

describe.concurrent('federation: remote threads reach threads.list through a federation finalize', () => {
  it.live(
    "B lists A's shared thread beside its own, marked by its mao:// id",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-remote-list-pair-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
        const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite') })
        const bob = yield* b.participant('bob')
        const first = yield* a.kernel.invoke(threadsCreate, { title: 'shared with B' })
        const resource = ResourceIds.of({ owner: a.did, thread: first.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, {
          resource,
          grantee: bob.id,
          operations: ['messages.list', 'messages.send', 'messages.watch'],
          ttlMs: 60_000,
        })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        yield* b.kernel.invoke(threadsCreate, { title: 'B local one' }).pipe(as(bob))
        yield* b.kernel.invoke(threadsCreate, { title: 'B local two' }).pipe(as(bob))

        const pageOne = yield* b.kernel.invoke(threadsList, { limit: 2 }).pipe(as(bob))
        assert.strictEqual(pageOne.threads.length, 2)
        assert.isNotNull(pageOne.next, 'two of three threads fit on page one')
        const pageTwo = yield* b.kernel.invoke(threadsList, { limit: 2, cursor: pageOne.next ?? undefined }).pipe(as(bob))
        assert.isNull(pageTwo.next, 'the last page has no next')
        assert.strictEqual(pageTwo.threads.length, 1, 'three threads over two pages of two')
        const seen = [...pageOne.threads, ...pageTwo.threads]
        const remote = seen.find(thread => thread.id === resource)
        assert.isDefined(remote, 'the remote thread is on one of the two pages')
        assert.strictEqual(remote?.project, null, 'a remote thread has no local project')
        assert.isTrue(seen.some(thread => thread.id === first.id) === false, 'the owner id never leaks; the resource id names it')
        assert.strictEqual(seen.filter(thread => thread.id.startsWith('mao://')).length, 1, 'exactly one remote row')
        assert.strictEqual(seen.length, 3, 'two local rows and the remote one')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations, a loopback HTTP call between them
  )

  it.live(
    'cached: a second list inside the TTL makes no peer call',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'cached' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const first = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        const second = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          first.threads.map(thread => thread.id),
          [resource],
        )
        assert.deepStrictEqual(
          second.threads.map(thread => thread.id),
          [resource],
        )
        const trail = yield* a.kernel.invoke(sharesAudit, { resource })
        const fetches = trail.filter(entry => entry.operation === 'threads.get')
        assert.strictEqual(fetches.length, 1, 'the second list reuses the cached row (default TTL 30 s)')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations + HTTP, and the audit read on the owner
  )

  it.live(
    'only the grantee sees it',
    () =>
      Effect.gen(function* () {
        const { a, b } = yield* startPair
        const bob = yield* b.participant('bob')
        const carol = yield* b.participant('carol')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'for bob only' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const forBob = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          forBob.threads.map(thread => thread.id),
          [resource],
        )
        const forCarol = yield* b.kernel.invoke(threadsList, {}).pipe(as(carol))
        assert.deepStrictEqual(forCarol.threads, [], 'another participant key on B holds no capability')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations + HTTP
  )

  it.live(
    'an unreachable owner keeps the cached row',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-remote-list-stale-' })
        const aScope = yield* Scope.make()
        // A closes before B's second list: the row must survive the owner going away.
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') }).pipe(Effect.provideService(Scope.Scope, aScope))
        const b = yield* startInstallation({
          databasePath: path.join(directory, 'b.sqlite'),
          federation: { remoteThreads: { ttlMs: 0 } },
        })
        const bob = yield* b.participant('bob')
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'stale' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 60_000 })
        yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
        const first = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          first.threads.map(thread => thread.id),
          [resource],
        )
        yield* Scope.close(aScope, Exit.void)
        const second = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))
        assert.deepStrictEqual(
          second.threads.map(thread => thread.id),
          [resource],
          'the cached row is kept when the refresh fails',
        )
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    15_000, // two installations + HTTP, then one shuts down mid-test
  )
})
