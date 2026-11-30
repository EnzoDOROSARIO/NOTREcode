import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel, Verdict } from '@maocode/kernel'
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

/**
 * The plugins a real home loads beside `runs`: config answers the servers setting, the fleet lists its workers, and
 * `harness.peers` admits only the owner installation — the three reads `runs.elsewhere` makes by operation id. Its
 * setup requires an `HttpClient`, so the kernel this test builds has one: nothing in this read may use it.
 */
const peerPlugins = () =>
  definePlugin({
    id: 'peer-fixture',
    version: '1.0.0',
    operations: [configGet, fleetWorkers, harnessPeers],
    setup: Effect.map(Effect.service(HttpClient.HttpClient), () => [
      contribute(configGet).impl({ name: 'servers', run: () => Effect.succeed(serversAnswer) }),
      contribute(fleetWorkers).impl({ name: 'workers', run: () => Effect.succeed(workersAnswer) }),
      // An admin-only read: the guard refuses a caller that is not the owner installation, which reads as `null` here.
      contribute(harnessPeers).admit({
        name: 'admin',
        guard: () => Effect.succeed(Verdict.deny('harness.peers is @admin: this caller is not the owner installation')),
      }),
      contribute(harnessPeers).impl({ name: 'enrolled', run: () => Effect.succeed([]) }),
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
          const kernel = yield* makeKernel([runsPlugin({ timerPollInterval: '1 day' }), peerPlugins()])
          const report = yield* kernel.invoke(runsElsewhere, {})

          // Names only: the address and the token reference a paired server carries stay in the config store.
          assert.deepStrictEqual(report.servers, [{ name: 'linux' }, { name: 'studio' }])
          // The fleet's own table: what it holds, how much of it is busy, and whether it is being released.
          assert.deepStrictEqual(report.workers, [{ id: 'builder', slots: 4, outstanding: 2, draining: false }])
          // Admin only, so this caller is refused and the field says so with `null` instead of an empty list.
          assert.isNull(report.machines)
          // Neither cache is served yet, and nothing was probed: `null` is "not checked", not "nothing there".
          assert.isNull(report.shared)
          assert.isNull(report.team)
          assert.isNull(report.runs)
          assert.deepStrictEqual(report.unreachable, [])
          assert.deepStrictEqual(yield* Ref.get(requests), [])

          // The rows both clients draw come from this very answer: a server nothing probed is `unknown`, never idle, and a
          // worker with outstanding requests is running.
          assert.isFalse(elsewhereProbed(report))
          assert.deepStrictEqual(
            elsewherePlaces(report).map(place => [place.id, place.state, place.runs]),
            [
              ['server:linux', 'unknown', 0],
              ['server:studio', 'unknown', 0],
              ['worker:builder', 'running', 2],
            ],
          )
        }),
      ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )
})
