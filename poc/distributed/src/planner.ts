import { Schema } from 'effect'

export const TestFile = Schema.Struct({ path: Schema.String, historicalMs: Schema.Number })
export type TestFile = typeof TestFile.Type

export const CostModel = Schema.Struct({
  /** Process start plus module load for one `node <file>`; added to every file's historical duration. */
  perFileSpawnMs: Schema.Number,
  /** Per shard: dispatch, snapshot materialization in the worker temp dir, result return. */
  workerStartupMs: Schema.Number,
  /** Per worker: the Prepare → Need → Blobs → Ready exchange. */
  syncRoundTripMs: Schema.Number,
  bandwidthBytesPerMs: Schema.Number,
})
export type CostModel = typeof CostModel.Type

export const defaultCostModel: CostModel = { perFileSpawnMs: 70, workerStartupMs: 40, syncRoundTripMs: 10, bandwidthBytesPerMs: 50_000 }

const ShardEstimate = Schema.Struct({
  workerId: Schema.String,
  files: Schema.Array(Schema.String),
  transferBytes: Schema.Number,
  transferMs: Schema.Number,
  runtimeMs: Schema.Number,
  totalMs: Schema.Number,
})
export type ShardEstimate = typeof ShardEstimate.Type

const RemoteEstimate = Schema.Struct({
  totalMs: Schema.Number,
  snapshotHashMs: Schema.Number,
  transferBytes: Schema.Number,
  shards: Schema.Array(ShardEstimate),
})
export type RemoteEstimate = typeof RemoteEstimate.Type

const placementReasons = ['forced', 'no-eligible-workers', 'local-below-remote-floor', 'local-cheaper', 'remote-cheaper'] as const

export const Placement = Schema.Struct({
  chosen: Schema.Literals(['local', 'remote']),
  reason: Schema.Literals(placementReasons),
  summary: Schema.String,
  local: Schema.Struct({ totalMs: Schema.Number, slots: Schema.Number }),
  /** Absent when the planner never needed the full remote estimate (no workers, or local beats the remote floor). */
  remote: Schema.optional(RemoteEstimate),
  remoteFloorMs: Schema.optional(Schema.Number),
  snapshotId: Schema.optional(Schema.String),
  costModel: CostModel,
})
export type Placement = typeof Placement.Type

export interface WorkerView {
  readonly id: string
  readonly slots: number
  readonly tools: ReadonlyArray<string>
}

const fileCost = (file: TestFile, model: CostModel) => file.historicalMs + model.perFileSpawnMs

/** Longest-processing-time-first bin packing: good enough balance for shards, deterministic for a given input. */
const packFiles = (input: { readonly files: ReadonlyArray<TestFile>; readonly bins: number; readonly model: CostModel }) => {
  const bins = Array.from({ length: Math.max(1, input.bins) }, (): { files: Array<string>; runtimeMs: number } => ({ files: [], runtimeMs: 0 }))
  const sorted = [...input.files].sort((left, right) => fileCost(right, input.model) - fileCost(left, input.model) || left.path.localeCompare(right.path))
  for (const file of sorted) {
    const lightest = bins.reduce((best, bin) => (bin.runtimeMs < best.runtimeMs ? bin : best))
    lightest.files.push(file.path)
    lightest.runtimeMs += fileCost(file, input.model)
  }
  return bins.filter(bin => bin.files.length > 0)
}

const shardSlots = (workers: ReadonlyArray<WorkerView>) => workers.flatMap(worker => Array.from({ length: worker.slots }, () => worker.id))

const estimateLocalMs = (input: { readonly files: ReadonlyArray<TestFile>; readonly slots: number; readonly model: CostModel }): number =>
  Math.max(...packFiles({ files: input.files, bins: input.slots, model: input.model }).map(bin => bin.runtimeMs), 0)

/** Remote cost with nothing to transfer: if local already beats it, hashing the workspace is wasted work. */
const estimateRemoteFloorMs = (input: {
  readonly files: ReadonlyArray<TestFile>
  readonly workers: ReadonlyArray<WorkerView>
  readonly model: CostModel
}): number => {
  const bins = packFiles({ files: input.files, bins: shardSlots(input.workers).length, model: input.model })
  return input.model.syncRoundTripMs + input.model.workerStartupMs + Math.max(...bins.map(bin => bin.runtimeMs), 0)
}

const estimateRemote = (input: {
  readonly files: ReadonlyArray<TestFile>
  readonly workers: ReadonlyArray<WorkerView>
  readonly missingBytes: (workerId: string) => number
  readonly snapshotHashMs: number
  readonly model: CostModel
}): RemoteEstimate => {
  const slots = shardSlots(input.workers)
  const bins = packFiles({ files: input.files, bins: slots.length, model: input.model })
  const shards = bins.map((bin, index) => {
    const workerId = slots[index] ?? 'unassigned'
    const transferBytes = input.missingBytes(workerId)
    const transferMs = input.model.syncRoundTripMs + transferBytes / input.model.bandwidthBytesPerMs
    return {
      workerId,
      files: bin.files,
      transferBytes,
      transferMs,
      runtimeMs: bin.runtimeMs,
      totalMs: transferMs + input.model.workerStartupMs + bin.runtimeMs,
    }
  })
  const transferBytes = [...new Set(shards.map(shard => shard.workerId))].reduce((total, workerId) => total + input.missingBytes(workerId), 0)
  return {
    totalMs: input.snapshotHashMs + Math.max(...shards.map(shard => shard.totalMs), 0),
    snapshotHashMs: input.snapshotHashMs,
    transferBytes,
    shards,
  }
}

const eligibleWorkers = (workers: ReadonlyArray<WorkerView>, requiredTool: string) =>
  workers.filter(worker => worker.tools.includes(requiredTool) && worker.slots > 0)

export class PlacementPlanner {
  static readonly eligibleWorkers = eligibleWorkers
  static readonly estimateLocalMs = estimateLocalMs
  static readonly estimateRemoteFloorMs = estimateRemoteFloorMs
  static readonly estimateRemote = estimateRemote
}
