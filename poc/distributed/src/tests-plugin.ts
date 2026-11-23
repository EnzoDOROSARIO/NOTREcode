import { Effect, type FileSystem, type Path, Schema } from 'effect'
import type { Digest } from 'effect/crypto'
import type { ChildProcessSpawner } from 'effect/process'
import { contribute, defineOperation, definePlugin, Kernel } from '@maocode/kernel'
import type { Coordinator } from './coordinator.ts'
import { type CostModel, defaultCostModel, Placement, PlacementPlanner, TestFile } from './planner.ts'
import { TestResult } from './protocol.ts'
import { runSharded } from './run-sharded.ts'
import { runTestFiles } from './run-test-files.ts'
import { type Snapshot, takeSnapshot } from './snapshot.ts'

const TestsInput = Schema.Struct({
  workspace: Schema.String,
  files: Schema.Array(TestFile),
  /** Concurrent test processes the local machine may run. */
  localSlots: Schema.Number,
  placement: Schema.optional(Schema.Literals(['auto', 'local', 'remote'])),
})
type TestsInput = typeof TestsInput.Type

const PlacementFailed = Schema.Struct({ _tag: Schema.Literal('PlacementFailed'), message: Schema.String })

export const fleetEnroll = defineOperation({
  id: 'fleet.enroll',
  kind: 'mutation',
  description: 'Issues a short-lived enrollment token a worker uses to join this coordinator. Runs only when the user asked.',
  input: Schema.Struct({ ttlMs: Schema.Number }),
  output: Schema.Struct({ url: Schema.String, token: Schema.String, expiresInMs: Schema.Number }),
})

export const fleetWorkers = defineOperation({
  id: 'fleet.workers',
  kind: 'query',
  description: 'Lists connected workers with their advertised capabilities and how many blobs each has cached.',
  input: Schema.Struct({}),
  output: Schema.Array(
    Schema.Struct({ id: Schema.String, cpus: Schema.Number, slots: Schema.Number, tools: Schema.Array(Schema.String), cachedBlobs: Schema.Number }),
  ),
})

export const testsPlan = defineOperation({
  id: 'tests.plan',
  kind: 'query',
  description: 'Estimates local versus sharded remote execution of a test list and explains which one wins.',
  input: TestsInput,
  output: Placement,
  error: PlacementFailed,
})

export const TestsRunOutput = Schema.Struct({
  placement: Placement,
  results: Schema.Array(TestResult),
  wallMs: Schema.Number,
  synced: Schema.Array(Schema.Struct({ workerId: Schema.String, blobs: Schema.Number, bytes: Schema.Number })),
  rescheduledShards: Schema.Number,
  ranLocallyAfterLoss: Schema.Number,
})

export const testsRun = defineOperation({
  id: 'tests.run',
  kind: 'mutation',
  description: 'Runs test files locally or sharded across workers, whichever tests.plan estimates is faster. Runs only when the user asked.',
  input: TestsInput,
  output: TestsRunOutput,
  error: PlacementFailed,
})

const placementFailed = (message: string) => ({ _tag: 'PlacementFailed' as const, message })

type PlatformServices = FileSystem.FileSystem | Path.Path | Digest.Digest | ChildProcessSpawner.ChildProcessSpawner

/** Reads the platform services from the caller once, so the operations run with whatever layer the entry point provided. */
export const makeDistributedTestsPlugin = Effect.fn('distributed-tests make')(function* (options: {
  readonly coordinator: Coordinator
  readonly costModel?: CostModel | undefined
}) {
  const services = yield* Effect.context<PlatformServices>()
  return definePlugin({
    id: 'distributed-tests',
    version: '0.0.0',
    operations: [fleetEnroll, fleetWorkers, testsPlan, testsRun],
    setup: Effect.sync(() => {
      const coordinator = options.coordinator
      const model = options.costModel ?? defaultCostModel
      // Planning hashes the workspace; tests.run reuses that snapshot instead of hashing twice.
      const snapshots = new Map<string, Snapshot>()
      const remember = (snapshot: Snapshot) => {
        if (snapshots.size >= 4) snapshots.clear()
        snapshots.set(snapshot.id, snapshot)
      }

      const plan = Effect.fn('tests plan')(function* (input: TestsInput) {
        const mode = input.placement ?? 'auto'
        const workers = PlacementPlanner.eligibleWorkers(
          (yield* coordinator.liveWorkers).map(worker => ({ id: worker.id, slots: worker.capabilities.slots, tools: worker.capabilities.tools })),
          'node',
        )
        const local = { totalMs: PlacementPlanner.estimateLocalMs({ files: input.files, slots: input.localSlots, model }), slots: input.localSlots }
        const base = { local, costModel: model }
        if (mode === 'local') return { ...base, chosen: 'local' as const, reason: 'forced' as const, summary: 'caller asked for local placement' }
        if (workers.length === 0) {
          return {
            ...base,
            chosen: 'local' as const,
            reason: 'no-eligible-workers' as const,
            summary: 'no connected worker advertises node; enroll one with fleet.enroll',
          }
        }
        const remoteFloorMs = PlacementPlanner.estimateRemoteFloorMs({ files: input.files, workers, model })
        if (mode === 'auto' && local.totalMs <= remoteFloorMs) {
          return {
            ...base,
            remoteFloorMs,
            chosen: 'local' as const,
            reason: 'local-below-remote-floor' as const,
            summary: `local ${Math.round(local.totalMs)} ms ≤ remote floor ${Math.round(remoteFloorMs)} ms (no transfer); workspace not even hashed`,
          }
        }
        const snapshot = yield* takeSnapshot(input.workspace).pipe(
          Effect.mapError(error => placementFailed(`${error.path}: ${error.message}`)),
          Effect.provide(services),
        )
        remember(snapshot)
        const remote = PlacementPlanner.estimateRemote({
          files: input.files,
          workers,
          missingBytes: workerId => coordinator.missingBytes(workerId, snapshot),
          snapshotHashMs: snapshot.hashMs,
          model,
        })
        const remoteWins = mode === 'remote' || remote.totalMs < local.totalMs
        const summary = `local ${Math.round(local.totalMs)} ms vs remote ${Math.round(remote.totalMs)} ms over ${remote.shards.length} shards (${remote.transferBytes} B to transfer)`
        return {
          ...base,
          remote,
          remoteFloorMs,
          snapshotId: snapshot.id,
          chosen: remoteWins ? ('remote' as const) : ('local' as const),
          reason: mode === 'remote' ? ('forced' as const) : remoteWins ? ('remote-cheaper' as const) : ('local-cheaper' as const),
          summary,
        }
      })

      const runLocally = (input: TestsInput) => (paths: ReadonlyArray<string>) =>
        runTestFiles({ directory: input.workspace, paths, slots: input.localSlots, ranOn: 'local' }).pipe(Effect.provide(services))

      const run = Effect.fn('tests run')(function* (input: TestsInput) {
        const startedAt = performance.now()
        const kernel = yield* Kernel
        const placement = yield* kernel.invoke(testsPlan, input)
        yield* Effect.annotateCurrentSpan({ files: input.files.length, chosen: placement.chosen, reason: placement.reason })
        const snapshot = placement.snapshotId === undefined ? undefined : snapshots.get(placement.snapshotId)
        const outcome =
          placement.chosen === 'remote' && placement.remote !== undefined && snapshot !== undefined
            ? yield* runSharded({ coordinator, snapshot, shards: placement.remote.shards, runLocally: runLocally(input) })
            : { results: yield* runLocally(input)(input.files.map(file => file.path)), syncs: [], rescheduled: 0, ranLocallyAfterLoss: 0 }
        return {
          placement,
          results: [...outcome.results].sort((left, right) => left.path.localeCompare(right.path)),
          wallMs: performance.now() - startedAt,
          synced: outcome.syncs,
          rescheduledShards: outcome.rescheduled,
          ranLocallyAfterLoss: outcome.ranLocallyAfterLoss,
        }
      })

      return [
        contribute(fleetEnroll).impl({
          name: 'coordinator',
          strength: 'default',
          run: input => Effect.map(coordinator.issueEnrollmentToken(input.ttlMs), token => ({ url: coordinator.url, token, expiresInMs: input.ttlMs })),
        }),
        contribute(fleetWorkers).impl({
          name: 'coordinator',
          strength: 'default',
          run: () =>
            Effect.map(coordinator.liveWorkers, workers =>
              workers.map(worker => ({
                id: worker.id,
                cpus: worker.capabilities.cpus,
                slots: worker.capabilities.slots,
                tools: worker.capabilities.tools,
                cachedBlobs: worker.cachedBlobs.size,
              })),
            ),
        }),
        contribute(testsPlan).impl({ name: 'cost-model', strength: 'default', run: plan }),
        contribute(testsRun).impl({ name: 'placement', strength: 'default', run }),
      ]
    }),
  })
})
