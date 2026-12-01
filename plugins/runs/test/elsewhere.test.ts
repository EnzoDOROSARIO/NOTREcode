import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, contribute, defineOperation, definePlugin, InvalidInput, makeKernel, OperationDenied, Verdict } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer, Ref, Schema } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { elsewherePlaces, elsewhereProbed, runsElsewhere } from '../src/contracts.ts'
import { runsPlugin } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes: the runs plugin journals through it. */
const database = temporaryDatabase('runs.sqlite')

/** What `config.get` answers for `web-app.servers`: two paired servers, one of them with a token reference. */
const serversAnswer = {
  settings: [
    {
      key: 'web-app.servers',
      plugin: 'web-app',
      // The address and the token are here, which is exactly why `runs.elsewhere` keeps only the name.
      value: [
        { name: 'linux', url: 'https://linux.example:3000', token: 'secret:VPS' },
        { name: 'studio', url: 'https://studio.example:3000' },
      ],
      source: 'installation',
    },
  ],
}

/** What `fleet.workers` answers: one connected worker with work outstanding. */
const workersAnswer = [{ id: 'builder', cpus: 8, slots: 4, tools: ['node'], platform: 'linux', cachedBlobs: 0, labels: [], outstanding: 2, draining: false }]

/** The owner-keyed resources the cache holds: two shared threads, and one row a team feed listed. */
const activeShare = 'mao://z6drunning/thread/active'
const idleShare = 'mao://z6drdle/thread/idle'
const feedShare = 'mao://z6dteam/thread/feed'
const refusedShare = 'mao://z6drefused/thread/refused'
const unreachableShare = 'mao://z6dunreachable/thread/unreachable'
const hungShare = 'mao://z6dhung/thread/hung'

/**
 * What `federation.remoteThreads.cached` answers here: the rows this installation already holds. Two are shared with
 * the caller (no team), one came from the `design` team's feed, and one is the thread nobody shared — which must never
 * reach the report.
 */
const cacheRows = [
  { resource: activeShare, owner: 'did:key:z6drunning', title: 'the active one', fetchedAt: 1_000, run: { id: 'run-1', status: 'running' }, team: null },
  { resource: idleShare, owner: 'did:key:z6drdle', title: 'the quiet one', fetchedAt: 2_000, run: null, team: null },
  { resource: feedShare, owner: 'did:key:z6dteam', title: 'the feed one', fetchedAt: 3_000, run: { id: 'run-9', status: 'queued' }, team: 'design' },
  { resource: refusedShare, owner: 'did:key:z6drefused', title: 'the refused one', fetchedAt: 4_000, run: { id: 'run-4', status: 'idle' }, team: null },
  { resource: unreachableShare, owner: 'did:key:z6dunreachable', title: 'the unreachable one', fetchedAt: 5_000, run: null, team: null },
  { resource: hungShare, owner: 'did:key:z6dhung', title: 'the hung one', fetchedAt: 6_000, run: null, team: null },
]

const configGet = defineOperation({
  id: 'config.get',
  kind: 'query',
  description: 'The `web-app.servers` setting, as the config plugin answers a read of it.',
  input: Schema.Struct({ key: Schema.optionalKey(Schema.String) }),
  output: Schema.Unknown,
})

const fleetWorkers = defineOperation({
  id: 'fleet.workers',
  kind: 'query',
  description: 'The connected workers a coordinator holds, as `fleet.workers` answers.',
  input: Schema.Struct({}),
  output: Schema.Unknown,
})

const harnessPeers = defineOperation({
  id: 'harness.peers',
  kind: 'query',
  description: 'The machines this installation may coordinate. Admin only, so a plain caller is refused.',
  input: Schema.Struct({}),
  output: Schema.Unknown,
})

const remoteThreadsCached = defineOperation({
  id: 'federation.remoteThreads.cached',
  kind: 'query',
  description: 'The threads this installation already holds, as the federation cache answers them.',
  input: Schema.Struct({ team: Schema.optionalKey(Schema.String) }),
  output: Schema.Unknown,
})

const peersCall = defineOperation({
  id: 'peers.call',
  kind: 'mutation',
  description: 'Calls a peer operation on the installation hosting `resource`.',
  input: Schema.Struct({ resource: Schema.String, operation: Schema.String, input: Schema.Json }),
  output: Schema.Unknown,
})

/** One `peers.call` a probe made, as the fixture saw it. */
interface PeerCall {
  readonly resource: string
  readonly operation: string
  readonly input: unknown
}

/**
 * How the fixture peer answers one resource: an active run, none, a refusal, an unreachable host, or an answer that
 * never comes (the deadline case).
 */
const answerOf = (resource: string): Effect.Effect<unknown, OperationDenied | InvalidInput> => {
  switch (resource) {
    case activeShare:
      return Effect.succeed([{ runId: 'run-1', kind: 'fixture', threadId: resource, state: 'running' }])
    case idleShare:
      return Effect.succeed([])
    case refusedShare:
      return Effect.fail(new OperationDenied({ operationId: 'peers.thread.read', by: 'peer', reason: 'the grant was revoked' }))
    case unreachableShare:
      // A host that did not answer is a failed call, never a refusal: the two must not read the same on a status screen.
      return Effect.fail(new InvalidInput({ operationId: 'peers.thread.read', by: 'transport', message: 'the host did not answer' }))
    case hungShare:
      // A peer that never answers: the check's own deadline is what must cut the wait short.
      return Effect.never
    default:
      return Effect.succeed([])
  }
}

/**
 * The plugins a real home loads beside `runs`: config answers the servers setting, the fleet lists its workers,
 * `harness.peers` admits only the owner installation, the federation cache holds the rows, and `peers.call` answers as
 * the peers the probe dials would. Its setup requires an `HttpClient`, so the kernel this test builds has one: nothing
 * in a local read may use it.
 */
const peerPlugins = (reports: { readonly calls: Ref.Ref<ReadonlyArray<PeerCall>>; readonly cache: Ref.Ref<number> }) =>
  definePlugin({
    id: 'peer-fixture',
    version: '1.0.0',
    operations: [configGet, fleetWorkers, harnessPeers, remoteThreadsCached, peersCall],
    setup: Effect.map(Effect.service(HttpClient.HttpClient), () => [
      contribute(configGet).impl({ name: 'servers', run: () => Effect.succeed(serversAnswer) }),
      contribute(fleetWorkers).impl({ name: 'workers', run: () => Effect.succeed(workersAnswer) }),
      // An admin-only read: the guard refuses a caller that is not the owner installation, which reads as `null` here.
      contribute(harnessPeers).admit({
        name: 'admin',
        guard: () => Effect.succeed(Verdict.deny('harness.peers is @admin: this caller is not the owner installation')),
      }),
      contribute(harnessPeers).impl({ name: 'enrolled', run: () => Effect.succeed([]) }),
      // One read of the cache, counted: a gated caller must not even look at it.
      contribute(remoteThreadsCached).impl({
        name: 'cache',
        run: () =>
          Effect.andThen(
            Ref.update(reports.cache, seen => seen + 1),
            Effect.succeed(cacheRows),
          ),
      }),
      contribute(peersCall).impl({
        name: 'peer',
        run: input =>
          Effect.andThen(
            Ref.update(reports.calls, seen => [...seen, { resource: input.resource, operation: input.operation, input: input.input }]),
            answerOf(input.resource),
          ),
      }),
    ]),
  })

/**
 * The kernel's `HttpClient`, recording every request and failing it: a read of what runs elsewhere is local data, so
 * a test that reaches the network fails rather than answering from it, and the record proves nothing was asked.
 */
const withRecordingClient = <A, E, R>(use: (requests: Ref.Ref<ReadonlyArray<string>>) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<string>>([])
    const client = HttpClient.make(request =>
      Ref.update(requests, seen => [...seen, request.url]).pipe(Effect.map(() => HttpClientResponse.fromWeb(request, new Response('{}')))),
    )
    return yield* Effect.provideService(use(requests), HttpClient.HttpClient, client)
  })

describe('runs.elsewhere', () => {
  it.effect(
    'with nothing beside the runs plugin served, every place is null and the read still answers',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' })])
        const report = yield* kernel.invoke(runsElsewhere, {})
        // A plugin this home does not load costs one failed lookup, not a failed command: each field says `null`.
        assert.deepStrictEqual(report, {
          servers: null,
          machines: null,
          workers: null,
          shared: null,
          team: null,
          runs: null,
          unreachable: [],
        })
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'each place is read from the operation that serves it, a refused read is null, and nothing is fetched',
    () =>
      withRecordingClient(requests =>
        Effect.gen(function* () {
          const calls = yield* Ref.make<ReadonlyArray<PeerCall>>([])
          const cache = yield* Ref.make(0)
          const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' }), peerPlugins({ calls, cache })])
          const report = yield* kernel.invoke(runsElsewhere, {})

          // Names only: the address and the token reference a paired server carries stay in the config store.
          assert.deepStrictEqual(report.servers, [{ name: 'linux' }, { name: 'studio' }])
          // The fleet's own table: what it holds, how much of it is busy, and whether it is being released.
          assert.deepStrictEqual(report.workers, [{ id: 'builder', slots: 4, outstanding: 2, draining: false }])
          // Admin only, so this caller is refused and the field says so with `null` instead of an empty list.
          assert.isNull(report.machines)
          // What it already holds: five held shares and one row a team feed listed, read from the cache alone.
          assert.lengthOf(report.shared ?? [], 5)
          assert.lengthOf(report.team ?? [], 1)
          // Nothing was probed: `runs` is "not checked", not "nothing there", and no place is recorded as checked.
          assert.isNull(report.runs)
          assert.isUndefined(report.probes)
          assert.deepStrictEqual(report.unreachable, [])
          assert.deepStrictEqual(yield* Ref.get(requests), [])
          assert.deepStrictEqual(yield* Ref.get(calls), [], 'a local read dials no peer')

          // The rows both clients draw come from this very answer: a server nothing probed is `unknown`, never idle, and a
          // worker with outstanding requests is running.
          assert.isFalse(elsewhereProbed(report))
          assert.deepStrictEqual(
            elsewherePlaces(report).map(place => [place.id, place.state, place.runs]),
            [
              ['server:linux', 'unknown', 0],
              ['server:studio', 'unknown', 0],
              ['worker:builder', 'running', 2],
              [`shared:did:key:z6drunning:${activeShare}`, 'running', 1],
              [`shared:did:key:z6drdle:${idleShare}`, 'unknown', 0],
              [`shared:did:key:z6drefused:${refusedShare}`, 'unknown', 0],
              [`shared:did:key:z6dunreachable:${unreachableShare}`, 'unknown', 0],
              [`shared:did:key:z6dhung:${hungShare}`, 'unknown', 0],
              [`team:did:key:z6dteam:${feedShare}`, 'running', 1],
            ],
          )
        }),
      ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'the cache answers shared and team apart, with no network call, and a thread nobody shared never appears',
    () =>
      withRecordingClient(requests =>
        Effect.gen(function* () {
          const calls = yield* Ref.make<ReadonlyArray<PeerCall>>([])
          const cache = yield* Ref.make(0)
          const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' }), peerPlugins({ calls, cache })])
          const report = yield* kernel.invoke(runsElsewhere, {})

          // A held share answers under `shared` with the run its owner last reported; a feed row answers under `team`.
          assert.deepStrictEqual(report.shared, [
            { owner: 'did:key:z6drunning', threadId: activeShare, title: 'the active one', state: 'running', updatedAt: 1_000 },
            { owner: 'did:key:z6drdle', threadId: idleShare, title: 'the quiet one', state: null, updatedAt: 2_000 },
            { owner: 'did:key:z6drefused', threadId: refusedShare, title: 'the refused one', state: null, updatedAt: 4_000 },
            { owner: 'did:key:z6dunreachable', threadId: unreachableShare, title: 'the unreachable one', state: null, updatedAt: 5_000 },
            { owner: 'did:key:z6dhung', threadId: hungShare, title: 'the hung one', state: null, updatedAt: 6_000 },
          ])
          assert.deepStrictEqual(report.team, [{ owner: 'did:key:z6dteam', threadId: feedShare, title: 'the feed one', state: 'queued', updatedAt: 3_000 }])
          assert.isNull(report.runs, 'the cache answers what it holds; it never claims what runs there')
          assert.strictEqual(yield* Ref.get(cache), 1, 'one read of the cache')
          assert.deepStrictEqual(yield* Ref.get(requests), [], 'no socket was opened')
          assert.deepStrictEqual(yield* Ref.get(calls), [], 'and no peer was dialled')

          // A cached share is a place with its own state, drawn from the cache alone: running, or unknown, never idle.
          const places = elsewherePlaces(report).filter(place => place.kind === 'thread' || place.kind === 'team')
          assert.deepStrictEqual(
            places.map(place => [place.id, place.state]),
            [
              [`shared:did:key:z6drunning:${activeShare}`, 'running'],
              [`shared:did:key:z6drdle:${idleShare}`, 'unknown'],
              [`shared:did:key:z6drefused:${refusedShare}`, 'unknown'],
              [`shared:did:key:z6dunreachable:${unreachableShare}`, 'unknown'],
              [`shared:did:key:z6dhung:${hungShare}`, 'unknown'],
              [`team:did:key:z6dteam:${feedShare}`, 'running'],
            ],
          )
        }),
      ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'a caller that is not the owner installation reads no inventory and borrows no stored key',
    () =>
      withRecordingClient(requests =>
        Effect.gen(function* () {
          const calls = yield* Ref.make<ReadonlyArray<PeerCall>>([])
          const cache = yield* Ref.make(0)
          const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' }), peerPlugins({ calls, cache })])
          // A paired device: it reached this kernel through a transport, so it carries a grant and is not the owner.
          const report = yield* kernel
            .invoke(runsElsewhere, { probe: true })
            .pipe(Effect.provideService(CallerGrant, new Set(['runs.elsewhere', 'harness.peers', 'peers.call'])))

          // The owner's own inventory (`harness.peers`) is not read for a restricted caller, and asking for a check does
          // not make this installation sign as the owner's participant or spend its paired-server token.
          assert.isNull(report.machines)
          assert.isNull(report.runs, 'a restricted caller gets no check')
          assert.isUndefined(report.probes)
          assert.deepStrictEqual(yield* Ref.get(calls), [], 'and no stored key signed a peer call')
          assert.deepStrictEqual(yield* Ref.get(requests), [])
          // What this caller holds under its own grant stays readable: the cache is scoped to the participant, not the owner.
          assert.strictEqual(yield* Ref.get(cache), 1, 'the cache is the caller’s own')
          assert.lengthOf(report.shared ?? [], 5)
          // The names this installation pairs stay readable: they are what the caller's own exposure covers.
          assert.deepStrictEqual(report.servers, [{ name: 'linux' }, { name: 'studio' }])
        }),
      ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  // Live clock: the check's budget is time, and a peer that answers too late must be cut short by it, not by a rule.
  it.live(
    'a check dials each held share once with a fixed runs.list, and never the redirected fallback',
    () =>
      withRecordingClient(requests =>
        Effect.gen(function* () {
          const calls = yield* Ref.make<ReadonlyArray<PeerCall>>([])
          const cache = yield* Ref.make(0)
          const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day', elsewhereProbe: { total: '300 millis' } }), peerPlugins({ calls, cache })])
          const report = yield* kernel.invoke(runsElsewhere, { probe: true })

          assert.isTrue(elsewhereProbed(report), 'a check is not a local read')
          // One call per held share, each to the peer read with a fixed `runs.list`: no thread id, no state filter the
          // caller chose, and never this installation's own `runs.list` (whose around contribution redirects).
          const seen = yield* Ref.get(calls)
          assert.deepStrictEqual(
            seen.map(call => [call.resource, call.operation, call.input]),
            [activeShare, idleShare, refusedShare, unreachableShare, hungShare].map(resource => [
              resource,
              'peers.thread.read',
              { thread: resource, operation: 'runs.list', input: { states: ['queued', 'running', 'waitingApproval', 'waiting'], limit: 1 } },
            ]),
          )
          assert.deepStrictEqual(yield* Ref.get(requests), [], 'the peer transport is the federation one, not a bare fetch')

          // Every checked share reports what it found. A refusal and a host that did not answer are not idle, and an
          // answer that never came is pending, not quiet.
          assert.deepStrictEqual(report.probes, {
            [`shared:did:key:z6drunning:${activeShare}`]: { state: 'running' },
            [`shared:did:key:z6drdle:${idleShare}`]: { state: 'idle' },
            [`shared:did:key:z6drefused:${refusedShare}`]: {
              state: 'refused',
              hint: 'the peer refused this installation’s grant on this thread: `mao sharing list` names what it still holds',
            },
            [`shared:did:key:z6dunreachable:${unreachableShare}`]: {
              state: 'unreachable',
              hint: 'the peer did not answer: check it is running `mao serve` and reachable from here',
            },
            [`shared:did:key:z6dhung:${hungShare}`]: {
              state: 'pending',
              hint: 'the check stopped before this peer answered: run Check now again',
            },
          })
          // The rows a probe found running are the `runs` list; the cache rows stay under `shared`, one row per thread.
          assert.deepStrictEqual(report.runs, [
            { owner: 'did:key:z6drunning', threadId: activeShare, title: 'the active one', state: 'running', updatedAt: report.runs?.[0]?.updatedAt ?? 0 },
          ])
          assert.deepStrictEqual(
            elsewherePlaces(report)
              .filter(place => place.kind === 'thread')
              .map(place => [place.id, place.state]),
            [
              [`shared:did:key:z6drunning:${activeShare}`, 'running'],
              [`shared:did:key:z6drdle:${idleShare}`, 'idle'],
              [`shared:did:key:z6drefused:${refusedShare}`, 'unreachable'],
              [`shared:did:key:z6dunreachable:${unreachableShare}`, 'unreachable'],
              [`shared:did:key:z6dhung:${hungShare}`, 'unknown'],
            ],
          )
        }),
      ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    20_000,
  )
})
