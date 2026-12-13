import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { defaultCostModel, type TestFile, type TestResult, testsPlan } from '../src/contracts.ts'
import { fleetPlugin } from '../src/plugin.ts'
import { PlacementPlanner, type WorkerView } from '../src/planner.ts'
import { TestHistory, type TestHistoryStore } from '../src/test-history.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

// The duration history `tests.run` records and `tests.plan` packs from: a real filesystem store, and a real kernel where
// the plan needs to show what it does with it. No worker joins, so the plan answers its cheap cases without hashing.

const result = (path: string, durationMs: number, exitCode = 0): TestResult => ({ path, exitCode, output: 'ok', durationMs, ranOn: 'local' })

const planFiles = (...paths: ReadonlyArray<string>): ReadonlyArray<TestFile> => paths.map(path => ({ path, historicalMs: 0 }))

const workers = (count: number): ReadonlyArray<WorkerView> =>
  Array.from({ length: count }, (_, index) => ({ id: `worker-${index + 1}`, slots: 1, tools: ['node'] }))

/** A store in a fresh directory; the body also gets the platform `FileSystem` the store writes through. */
const scenario = (title: string, body: (store: TestHistoryStore) => Effect.Effect<void, unknown, FileSystem.FileSystem>) =>
  it.effect(title, () =>
    live(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-test-history-' })
        const store = yield* TestHistory.open({ directory: path.join(directory, 'fleet') })
        yield* body(store)
      }),
    ),
  )

/** The fleet plugin with the history contributions registered next to it, as the plugin's own setup does once wired. */
const kernelWithHistory = (options: { readonly root: string; readonly store: TestHistoryStore }) =>
  Effect.gen(function* () {
    const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
    const services = yield* Layer.build(Layer.merge(Workspace.layer(options.root), ShellJobs.layer))
    const history = definePlugin({
      id: 'test-history',
      version: '1.0.0',
      operations: [TestHistory.query],
      setup: Effect.succeed(TestHistory.contributions(options.store)),
    })
    return yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator }), history]).pipe(Effect.provide(services))
  })

describe.concurrent('test duration history', () => {
  scenario('a run records each file duration and outcome per workspace, and the latest run wins', store =>
    Effect.gen(function* () {
      yield* store.record({
        workspace: '/repo',
        at: 1,
        results: [result('tests/a.test.mjs', 9_000), result('tests/b.test.mjs', 1_000, 1)],
      })
      yield* store.record({ workspace: '/repo', at: 2, results: [result('tests/a.test.mjs', 8_000)] })
      yield* store.record({ workspace: '/other', at: 3, results: [result('tests/a.test.mjs', 12_000)] })

      assert.deepStrictEqual(
        [...(yield* store.durations('/repo'))],
        [
          ['tests/a.test.mjs', 8_000],
          ['tests/b.test.mjs', 1_000],
        ],
      )
      assert.deepStrictEqual(
        (yield* store.list({ workspace: '/repo', limit: 10 })).map(entry => [entry.file, entry.durationMs, entry.exitCode, entry.runs, entry.lastAt]),
        [
          ['tests/a.test.mjs', 8_000, 0, 2, 2],
          ['tests/b.test.mjs', 1_000, 1, 1, 1],
        ],
      )
      assert.strictEqual(yield* store.runs('/repo'), 2)
      // A workspace nobody ran is no history at all, not another workspace's durations.
      assert.strictEqual((yield* store.durations('/unknown')).size, 0)
    }),
  )

  scenario('two runs where one file took 9 s and the other 1 s put the slow file on its own shard', store =>
    Effect.gen(function* () {
      yield* store.record({ workspace: '/repo', at: 1, results: [result('tests/a.test.mjs', 9_000)] })
      yield* store.record({ workspace: '/repo', at: 2, results: [result('tests/b.test.mjs', 1_000)] })

      const applied = PlacementPlanner.applyHistory({
        files: planFiles('tests/a.test.mjs', 'tests/b.test.mjs'),
        durations: yield* store.durations('/repo'),
      })
      assert.strictEqual(applied.note, 'recorded duration for 2 of 2 test files; longest first')
      const remote = PlacementPlanner.estimateRemote({
        files: applied.files,
        workers: workers(2),
        missingBytes: () => 0,
        snapshotHashMs: 0,
        model: defaultCostModel,
      })
      assert.deepStrictEqual(
        remote.shards.map(shard => [shard.workerId, shard.files, shard.runtimeMs]),
        [
          ['worker-1', ['tests/a.test.mjs'], 9_000 + defaultCostModel.perFileSpawnMs],
          ['worker-2', ['tests/b.test.mjs'], 1_000 + defaultCostModel.perFileSpawnMs],
        ],
      )
    }),
  )

  scenario('no history says so, and the plan splits the same-cost files by count', store =>
    Effect.gen(function* () {
      const durations = yield* store.durations('/repo')
      assert.strictEqual(durations.size, 0)
      const applied = PlacementPlanner.applyHistory({
        files: planFiles('tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs', 'tests/d.test.mjs'),
        durations,
      })
      assert.strictEqual(applied.note, 'no duration history; split by count')
      assert.deepStrictEqual(applied.files, planFiles('tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs', 'tests/d.test.mjs'))
      const remote = PlacementPlanner.estimateRemote({
        files: applied.files,
        workers: workers(2),
        missingBytes: () => 0,
        snapshotHashMs: 0,
        model: defaultCostModel,
      })
      assert.deepStrictEqual(
        remote.shards.map(shard => shard.files),
        [
          ['tests/a.test.mjs', 'tests/c.test.mjs'],
          ['tests/b.test.mjs', 'tests/d.test.mjs'],
        ],
      )
    }),
  )

  scenario('a store file that is not history reads as no history instead of failing the plan', store =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(store.file.slice(0, store.file.lastIndexOf('/')), { recursive: true })
      yield* fs.writeFileString(store.file, 'not json at all')
      assert.strictEqual((yield* store.durations('/repo')).size, 0)
      yield* store.record({ workspace: '/repo', at: 5, results: [result('tests/a.test.mjs', 400)] })
      assert.deepStrictEqual([...(yield* store.durations('/repo'))], [['tests/a.test.mjs', 400]])
    }),
  )

  // A live test: building a kernel needs the scope and the plugin setups' services, and nothing here waits on a clock.
  it.live('a recorded run is what tests.plan estimates from, and a plan with none says it splits by count', () =>
    live(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-test-history-plan-' })
        const store = yield* TestHistory.open({ directory: path.join(root, 'fleet') })
        const kernel = yield* kernelWithHistory({ root, store })
        const input = { workspace: root, files: planFiles('tests/a.test.mjs'), localSlots: 1 }

        const empty = yield* kernel.invoke(testsPlan, input)
        assert.strictEqual(empty.local.totalMs, defaultCostModel.perFileSpawnMs, 'with nothing recorded the file costs its spawn alone')
        assert.include(empty.summary, 'no duration history; split by count')

        // The same run the observer records, without spawning a test process for it.
        yield* store.record({ workspace: root, at: 1, results: [result('tests/a.test.mjs', 9_000)] })
        const recorded = yield* kernel.invoke(testsPlan, input)
        assert.strictEqual(recorded.local.totalMs, 9_000 + defaultCostModel.perFileSpawnMs, 'the recorded 9 s is what the estimate uses')
        assert.include(recorded.summary, 'recorded duration for 1 of 1 test files; longest first')

        const history = yield* kernel.invoke(TestHistory.query, { workspace: root })
        assert.deepStrictEqual(
          history.entries.map(entry => [entry.file, entry.durationMs, entry.exitCode, entry.runs]),
          [['tests/a.test.mjs', 9_000, 0, 1]],
        )
        assert.strictEqual(history.runs, 1)
        assert.strictEqual(history.note, 'recorded duration for 1 of 1 test files; longest first')
      }),
    ),
  )

  // The contributions are what make the history reach the operations; the plan test above drives prepare and finalize
  // for real, and this keeps the recorder honest about the operation and phase it listens on.
  scenario('the contributions answer the query, fill and explain the plan, and record each finished run', store =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        TestHistory.contributions(store).map(contribution => [contribution.operationId, contribution.spec.phase]),
        [
          ['tests.history', 'impl'],
          ['tests.plan', 'prepare'],
          ['tests.plan', 'finalize'],
          ['tests.run', 'observe'],
        ],
      )
    }),
  )
})
