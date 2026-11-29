import { assert, describe, it } from '@effect/vitest'
import type { CostModel, TestFile } from '../src/contracts.ts'
import { defaultCostModel } from '../src/contracts.ts'
import { PlacementPlanner, type WorkerView } from '../src/planner.ts'

// Pure cost-model checks: the numbers the planner decides from, with no workspace, worker or clock involved.
const files = (count: number, historicalMs: number): ReadonlyArray<TestFile> =>
  Array.from({ length: count }, (_, index) => ({ path: `tests/t${String(index + 1).padStart(2, '0')}.test.mjs`, historicalMs }))
const workers = (count: number): ReadonlyArray<WorkerView> =>
  Array.from({ length: count }, (_, index) => ({ id: `worker-${index + 1}`, slots: 1, tools: ['node'] }))

describe.concurrent('placement cost model', () => {
  it('a tiny job: local estimate is at or below the remote floor, so the workspace need not be hashed', () => {
    const tiny = files(1, 10)
    const local = PlacementPlanner.estimateLocalMs({ files: tiny, slots: 1, model: defaultCostModel })
    const floor = PlacementPlanner.estimateRemoteFloorMs({ files: tiny, workers: workers(3), model: defaultCostModel })
    assert.strictEqual(local, 10 + 70)
    assert.strictEqual(floor, 10 + 40 + 80)
    assert.isAtMost(local, floor)
  })

  it('a big job: LPT packs 12 files into 3 balanced shards and remote beats local', () => {
    const big = files(12, 200)
    const local = PlacementPlanner.estimateLocalMs({ files: big, slots: 1, model: defaultCostModel })
    const remote = PlacementPlanner.estimateRemote({ files: big, workers: workers(3), missingBytes: () => 66_742, snapshotHashMs: 20, model: defaultCostModel })
    assert.strictEqual(local, 12 * 270)
    assert.deepStrictEqual(
      remote.shards.map(shard => [shard.workerId, shard.files.map(file => file.slice(6, 9))]),
      [
        ['worker-1', ['t01', 't04', 't07', 't10']],
        ['worker-2', ['t02', 't05', 't08', 't11']],
        ['worker-3', ['t03', 't06', 't09', 't12']],
      ],
    )
    assert.isTrue(remote.shards.every(shard => shard.runtimeMs === 4 * 270))
    assert.strictEqual(remote.transferBytes, 3 * 66_742)
    assert.closeTo(remote.totalMs, 20 + 10 + 66_742 / 50_000 + 40 + 4 * 270, 1e-9)
    assert.isBelow(remote.totalMs, local)
  })

  it('missing bytes on a slow link can make remote lose to local after hashing', () => {
    const job = files(3, 10)
    const slowLink: CostModel = { ...defaultCostModel, bandwidthBytesPerMs: 10 }
    const local = PlacementPlanner.estimateLocalMs({ files: job, slots: 1, model: slowLink })
    const remote = PlacementPlanner.estimateRemote({ files: job, workers: workers(3), missingBytes: () => 66_742, snapshotHashMs: 0, model: slowLink })
    assert.strictEqual(local, 3 * 80)
    assert.isBelow(PlacementPlanner.estimateRemoteFloorMs({ files: job, workers: workers(3), model: slowLink }), local)
    assert.isAbove(remote.totalMs, local)
  })

  it('more local slots shrink the local estimate to the heaviest bin', () => {
    assert.strictEqual(PlacementPlanner.estimateLocalMs({ files: files(4, 30), slots: 2, model: defaultCostModel }), 2 * 100)
    assert.strictEqual(PlacementPlanner.estimateLocalMs({ files: [], slots: 2, model: defaultCostModel }), 0)
  })

  it('only workers that advertise the tool and have slots are eligible', () => {
    const fleet: ReadonlyArray<WorkerView> = [
      { id: 'a', slots: 1, tools: ['node'] },
      { id: 'b', slots: 0, tools: ['node'] },
      { id: 'c', slots: 2, tools: ['python'] },
    ]
    assert.deepStrictEqual(
      PlacementPlanner.eligibleWorkers(fleet, 'node').map(worker => worker.id),
      ['a'],
    )
  })

  it('the cheap decisions are explained before hashing: forced local, no worker, below the remote floor', () => {
    assert.deepStrictEqual(PlacementPlanner.earlyDecision({ mode: 'local', localMs: 5_000, workerCount: 3, requiredTool: 'node', remoteFloorMs: 100 }), {
      chosen: 'local',
      reason: 'forced',
      summary: 'caller asked for local placement',
    })
    const noWorkers = PlacementPlanner.earlyDecision({ mode: 'auto', localMs: 5_000, workerCount: 0, requiredTool: 'node', remoteFloorMs: undefined })
    assert.strictEqual(noWorkers?.reason, 'no-eligible-workers')
    assert.include(noWorkers?.summary ?? '', 'fleet.enroll')
    const belowFloor = PlacementPlanner.earlyDecision({ mode: 'auto', localMs: 80, workerCount: 3, requiredTool: 'node', remoteFloorMs: 130 })
    assert.strictEqual(belowFloor?.reason, 'local-below-remote-floor')
    assert.include(belowFloor?.summary ?? '', 'workspace not even hashed')
    // A forced remote run and a big job both need the real estimate, so the planner hashes the workspace.
    assert.isUndefined(PlacementPlanner.earlyDecision({ mode: 'remote', localMs: 80, workerCount: 3, requiredTool: 'node', remoteFloorMs: 130 }))
    // Forced remote with no worker is the caller's error to see, not a quiet local run.
    assert.isUndefined(PlacementPlanner.earlyDecision({ mode: 'remote', localMs: 80, workerCount: 0, requiredTool: 'node', remoteFloorMs: undefined }))
    assert.isUndefined(PlacementPlanner.earlyDecision({ mode: 'auto', localMs: 5_000, workerCount: 1, requiredTool: 'node', remoteFloorMs: 130 }))
  })

  it('the compared decision names the winner and says why', () => {
    const job = files(3, 200)
    const remote = PlacementPlanner.estimateRemote({ files: job, workers: workers(3), missingBytes: () => 0, snapshotHashMs: 5, model: defaultCostModel })
    const localMs = PlacementPlanner.estimateLocalMs({ files: job, slots: 1, model: defaultCostModel })
    const cheaper = PlacementPlanner.compare({ mode: 'auto', localMs, remote })
    assert.strictEqual(cheaper.chosen, 'remote')
    assert.strictEqual(cheaper.reason, 'remote-cheaper')
    assert.include(cheaper.summary, 'B to transfer')
    const forced = PlacementPlanner.compare({ mode: 'remote', localMs, remote })
    assert.strictEqual(forced.reason, 'forced')
    assert.include(forced.summary, 'caller asked for worker placement')
    const expensive = PlacementPlanner.compare({ mode: 'auto', localMs, remote: { ...remote, totalMs: localMs + 1 } })
    assert.strictEqual(expensive.chosen, 'local')
    assert.strictEqual(expensive.reason, 'local-cheaper')
  })

  it('recorded durations fill the plan input, and a plan with none says it splits by count', () => {
    const input = [
      { path: 'tests/a.test.mjs', historicalMs: 0 },
      { path: 'tests/b.test.mjs', historicalMs: 0 },
    ]
    const applied = PlacementPlanner.applyHistory({ files: input, durations: new Map([['tests/a.test.mjs', 9_000]]) })
    assert.deepStrictEqual(applied.files, [
      { path: 'tests/a.test.mjs', historicalMs: 9_000 },
      { path: 'tests/b.test.mjs', historicalMs: 0 },
    ])
    assert.strictEqual(applied.note, 'recorded duration for 1 of 2 test files; longest first')
    const none = PlacementPlanner.applyHistory({ files: input, durations: new Map() })
    assert.deepStrictEqual(none.files, input)
    assert.strictEqual(none.note, 'no duration history; split by count')
    assert.strictEqual(PlacementPlanner.noDurationHistory, 'no duration history; split by count')
  })
})
