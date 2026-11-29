import type { CostModel, PlacementReason, RemoteEstimate, TestFile } from './contracts.ts'

export interface WorkerView {
  readonly id: string
  readonly slots: number
  readonly tools: ReadonlyArray<string>
}

/** One LPT bin: the files it holds and their estimated runtime, without transfer or startup. */
export interface ShardBin {
  readonly files: ReadonlyArray<string>
  readonly runtimeMs: number
}

interface EstimateInput {
  readonly files: ReadonlyArray<TestFile>
  readonly model: CostModel
}

export interface EarlyDecision {
  readonly chosen: 'local'
  readonly reason: PlacementReason
  readonly summary: string
}

export interface ComparedDecision {
  readonly chosen: 'local' | 'remote'
  readonly reason: PlacementReason
  readonly summary: string
}

const fileCost = (file: TestFile, model: CostModel) => file.historicalMs + model.perFileSpawnMs

/** What a plan says when it packs from no recorded duration: every bin then holds the same count of files. */
const noDurationHistory = 'no duration history; split by count'

/** A plan input with the recorded durations filled in, and the sentence that explains how it was packed. */
interface HistoryApplied {
  readonly files: ReadonlyArray<TestFile>
  readonly note: string
}

/**
 * Fills each file's `historicalMs` from what `tests.run` recorded for it, keeping the caller's number for a file no run
 * covers (a new test file). The note is the plan's own explanation: how much of it is measured, or that none of it is.
 */
const applyHistory = (input: { readonly files: ReadonlyArray<TestFile>; readonly durations: ReadonlyMap<string, number> }): HistoryApplied => {
  let known = 0
  const files = input.files.map(file => {
    const recorded = input.durations.get(file.path)
    if (recorded === undefined) return file
    known += 1
    return { path: file.path, historicalMs: recorded }
  })
  return { files, note: historyNote({ known, total: input.files.length }) }
}

const historyNote = (input: { readonly known: number; readonly total: number }): string =>
  input.known === 0 ? noDurationHistory : `recorded duration for ${input.known} of ${input.total} test files; longest first`

/** Longest-processing-time-first bin packing: good enough balance for shards, deterministic for a given input. */
const packFiles = (input: EstimateInput & { readonly bins: number }): ReadonlyArray<ShardBin> => {
  const bins: Array<{ files: Array<string>; runtimeMs: number }> = Array.from({ length: Math.max(1, input.bins) }, () => ({
    files: [],
    runtimeMs: 0,
  }))
  const sorted = [...input.files].sort((left, right) => fileCost(right, input.model) - fileCost(left, input.model) || left.path.localeCompare(right.path))
  for (const file of sorted) {
    const lightest = bins.reduce((best, bin) => (bin.runtimeMs < best.runtimeMs ? bin : best))
    lightest.files.push(file.path)
    lightest.runtimeMs += fileCost(file, input.model)
  }
  return bins.filter(bin => bin.files.length > 0)
}

/** One slot per worker slot: a worker with two slots takes two shards. The order is the assignment order. */
const shardSlots = (workers: ReadonlyArray<WorkerView>) => workers.flatMap(worker => Array.from({ length: worker.slots }, () => worker.id))

const estimateLocalMs = (input: EstimateInput & { readonly slots: number }): number =>
  Math.max(...packFiles({ files: input.files, bins: input.slots, model: input.model }).map(bin => bin.runtimeMs), 0)

/** Remote cost with nothing to transfer: if local already beats it, hashing the workspace is wasted work. */
const estimateRemoteFloorMs = (input: EstimateInput & { readonly workers: ReadonlyArray<WorkerView> }): number => {
  const bins = packFiles({ files: input.files, bins: shardSlots(input.workers).length, model: input.model })
  return input.model.syncRoundTripMs + input.model.workerStartupMs + Math.max(...bins.map(bin => bin.runtimeMs), 0)
}

const estimateRemote = (
  input: EstimateInput & {
    readonly workers: ReadonlyArray<WorkerView>
    readonly missingBytes: (workerId: string) => number
    readonly snapshotHashMs: number
  },
): RemoteEstimate => {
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

/**
 * The cost model behind `tests.plan`, as pure functions: no workspace, worker or clock is read here, so its decisions
 * are unit-testable without a cluster. `earlyDecision` answers the cheap cases (local forced, no worker, below the
 * remote floor) before any hashing; `compare` answers the rest once the workspace was hashed; `applyHistory` turns the
 * durations `tests.run` recorded into the file list it packs, and says when it had none.
 */
export class PlacementPlanner {
  static readonly fileCost = fileCost
  static readonly applyHistory = applyHistory
  static readonly historyNote = historyNote
  static readonly noDurationHistory = noDurationHistory
  static readonly packFiles = packFiles
  static readonly eligibleWorkers = eligibleWorkers
  static readonly estimateLocalMs = estimateLocalMs
  static readonly estimateRemoteFloorMs = estimateRemoteFloorMs
  static readonly estimateRemote = estimateRemote

  static readonly earlyDecision = (input: {
    readonly mode: 'auto' | 'local' | 'remote'
    readonly localMs: number
    readonly workerCount: number
    readonly requiredTool: string
    readonly remoteFloorMs: number | undefined
  }): EarlyDecision | undefined => {
    if (input.mode === 'local') return { chosen: 'local', reason: 'forced', summary: 'caller asked for local placement' }
    // A forced remote run with no eligible worker is an error, not a silent local run: the caller decides.
    if (input.workerCount === 0 && input.mode === 'auto')
      return {
        chosen: 'local',
        reason: 'no-eligible-workers',
        summary: `no connected worker advertises ${input.requiredTool}; enroll one with fleet.enroll`,
      }
    if (input.mode === 'auto' && input.remoteFloorMs !== undefined && input.localMs <= input.remoteFloorMs)
      return {
        chosen: 'local',
        reason: 'local-below-remote-floor',
        summary: `local ${Math.round(input.localMs)} ms ≤ remote floor ${Math.round(input.remoteFloorMs)} ms (no transfer); workspace not even hashed`,
      }
    return undefined
  }

  static readonly compare = (input: {
    readonly mode: 'auto' | 'local' | 'remote'
    readonly localMs: number
    readonly remote: RemoteEstimate
  }): ComparedDecision => {
    const counts = `local ${Math.round(input.localMs)} ms vs remote ${Math.round(input.remote.totalMs)} ms over ${input.remote.shards.length} shards (${input.remote.transferBytes} B to transfer)`
    if (input.mode === 'remote') return { chosen: 'remote', reason: 'forced', summary: `caller asked for worker placement: ${counts}` }
    if (input.remote.totalMs < input.localMs) return { chosen: 'remote', reason: 'remote-cheaper', summary: counts }
    return { chosen: 'local', reason: 'local-cheaper', summary: counts }
  }
}
