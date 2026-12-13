import { assert, describe, it } from '@effect/vitest'
import { runsElsewhere } from '@notrecode/runs/contracts'
import { runsPlugin } from '@notrecode/runs'
import { threadsCreate, threadsList } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Tracer } from 'effect'
import { capabilitiesAccept, capabilitiesGrant, Invitation } from '../src/contracts.ts'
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

/**
 * Two real installations, each running the runs plugin beside federation: A hosts two threads, and B's bob holds a
 * `messages.list` grant on one of them and has listed it once. The other thread is A's alone — nothing shared it — and
 * the check must never reach it.
 */
const startSharedPair = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-elsewhere-share-' })
  const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [runsPlugin({ timerPollInterval: '1 day' })] })
  const b = yield* startInstallation({ databasePath: path.join(directory, 'b.sqlite'), plugins: [runsPlugin({ timerPollInterval: '1 day' })] })
  const bob = yield* b.participant('bob')
  const shared = yield* a.kernel.invoke(threadsCreate, { title: 'the shared design' })
  const unshared = yield* a.kernel.invoke(threadsCreate, { title: 'A keeps this one' })
  const resource = ResourceIds.of({ owner: a.did, thread: shared.id })
  const invitation = yield* a.kernel.invoke(capabilitiesGrant, { resource, grantee: bob.id, operations: ['messages.list'], ttlMs: 600_000 })
  yield* b.kernel.invoke(capabilitiesAccept, overTheWire(Invitation, invitation))
  // Fill B's cache the way a person would: by listing the thread the peer shared with them.
  const listed = yield* b.kernel.invoke(threadsList, {}).pipe(as(bob))

  return { a, b, bob, resource, listed, unshared: ResourceIds.of({ owner: a.did, thread: unshared.id }) }
})

describe.concurrent('runs.elsewhere over a real peer route', () => {
  it.live(
    'a held share is asked once through the signed peer route, and nothing shared is absent',
    () =>
      Effect.gen(function* () {
        const { b, bob, resource, unshared, a, listed } = yield* startSharedPair
        assert.deepStrictEqual(
          listed.threads.map(row => row.id),
          [resource],
          'only the thread A shared is cached here',
        )

        const checkTracer = recordingTracer()
        // bob as this installation knows him: a person here, not a participant acting for another installation.
        const person = { id: bob.id, kind: 'human' } as const
        const report = yield* b.kernel.invoke(runsElsewhere, { probe: true }).pipe(as(person), Effect.provideService(Tracer.Tracer, checkTracer.tracer))

        // The share answers under `shared`, and the thread A never shared is nowhere in the answer: no discovery runs, so
        // a resource this installation holds no grant on is not even named.
        assert.deepStrictEqual(
          (report.shared ?? []).map(row => [row.owner, row.threadId, row.title]),
          [[a.did, resource, 'the shared design']],
        )
        assert.notInclude(JSON.stringify(report), unshared)

        // The check asked A once, through the peer read with a fixed `runs.list`: A holds no run on that thread, so the
        // answer is idle — an answer, not a guess.
        assert.deepStrictEqual(report.probes, { [`shared:${a.did}:${resource}`]: { state: 'idle' } })
        assert.deepStrictEqual(report.runs, [], 'a check that found nothing running is still an answer')
        assert.isBelow(peerRequests(checkTracer.spans).length, 3, 'one ask per held share, never a fan-out')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // two real installations, one signed round trip
  )

  it.live(
    'without `probe` the same answer comes from this installation alone, with no peer request',
    () =>
      Effect.gen(function* () {
        const { a, b, bob, resource } = yield* startSharedPair
        const { spans, tracer } = recordingTracer()
        const report = yield* b.kernel.invoke(runsElsewhere, {}).pipe(as({ id: bob.id, kind: 'human' }), Effect.provideService(Tracer.Tracer, tracer))
        assert.deepStrictEqual(
          (report.shared ?? []).map(row => row.threadId),
          [resource],
        )
        assert.isNull(report.runs, 'a local read is "not checked", never "nothing runs"')
        assert.isUndefined(report.probes)
        assert.strictEqual(peerRequests(spans).length, 0, 'a local read dials no peer')
        assert.isString(a.did)
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    20_000, // two real installations, one loopback list
  )
})
