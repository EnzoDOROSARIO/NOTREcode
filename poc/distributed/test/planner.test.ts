import { assert, describe, it } from '@effect/vitest'
import { type CostModel, defaultCostModel, PlacementPlanner, type TestFile, type WorkerView } from '../src/planner.ts'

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

  it('missing bytes on a slow link can make remote lose to local', () => {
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
})
