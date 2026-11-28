/* oxlint-disable antislop/no-export-bag -- this module is the one shard seam: the entry point and the tests share the split, the merge and the line prefixer. */
import { Effect } from 'effect'
import type { RemoteWorker } from './worker.ts'

export interface Shard {
  readonly index: number
  readonly total: number
}

export interface ShardAssignment {
  readonly workerId: string
  readonly shard: Shard
}

/**
 * One shard per worker. Vitest derives the chunks from the file list its own filters produced, so the split needs no
 * inventory of this repository and stays correct when a run is narrowed with file filters.
 */
export const planShards = (workers: ReadonlyArray<Pick<RemoteWorker, 'workerId'>>): ReadonlyArray<ShardAssignment> =>
  workers.map((worker, index) => ({ workerId: worker.workerId, shard: { index: index + 1, total: workers.length } }))

/**
 * `--shard` is what makes several workers hold disjoint files; `--passWithNoTests` keeps a shard green when the file
 * filters leave its chunk empty. A lone worker keeps the plain single run, so one remote machine behaves as before.
 */
export const shardArgs = (shard: Shard): ReadonlyArray<string> => (shard.total > 1 ? [`--shard=${shard.index}/${shard.total}`, '--passWithNoTests'] : [])

export interface ShardTranscript {
  readonly stdout: ReadonlyArray<string>
  readonly stderr: ReadonlyArray<string>
}

export interface ShardRun {
  readonly workerId: string
  readonly shard: Shard
  readonly exitCode: number
  readonly timedOut: boolean
  readonly seconds: number
  readonly transcript: ShardTranscript
  /** The worker this shard was planned for, when a connection failure moved it to another one. */
  readonly reroutedFrom?: string | undefined
}

/** A shard no worker could take: every candidate failed to hold the connection. */
export interface ShardFailure {
  readonly shard: Shard
  readonly workerId: string
  readonly message: string
}

/** A worker that never joined. Its shard is planned again on the workers that did, so the run keeps its coverage. */
export interface UnconnectedWorker {
  readonly workerId: string
  readonly message: string
}

export interface MergedShards {
  readonly exitCode: number
  readonly lines: ReadonlyArray<string>
}

const indent = (lines: ReadonlyArray<string>, channel: string) => lines.map(line => `  ${channel} ${line}`)

/**
 * One report for the whole fan-out: what ran where, the tail of every shard's own output, the workers that never joined
 * and the shards that never found a worker. A shard that moved keeps both names, so a green run still shows the worker
 * that did not answer.
 */
export const mergeShardRuns = (input: {
  readonly project: string
  readonly runs: ReadonlyArray<ShardRun>
  readonly failures?: ReadonlyArray<ShardFailure>
  readonly unconnected?: ReadonlyArray<UnconnectedWorker>
}): MergedShards => {
  const failures = input.failures ?? []
  const unconnected = input.unconnected ?? []
  const workers = [...new Set(input.runs.map(run => run.workerId))].sort()
  const lines: Array<string> = []
  for (const worker of unconnected) lines.push(`[remote] ${worker.workerId} did not connect: ${worker.message}; its work moved to the workers that did`)
  if (workers.length > 0) lines.push(`[remote] ${input.project}: ${input.runs.length} shards on ${workers.join(', ')}`)
  else lines.push(`[remote] ${input.project}: no worker ran a shard`)
  for (const run of input.runs) {
    const status = run.timedOut ? 'timed out' : `exit ${run.exitCode}`
    const moved = run.reroutedFrom === undefined ? '' : ` (moved from ${run.reroutedFrom})`
    lines.push(`[remote] shard ${run.shard.index}/${run.shard.total} on ${run.workerId}${moved}: ${status} in ${run.seconds.toFixed(1)}s`)
    lines.push(...indent(run.transcript.stdout, '[stdout]'))
    lines.push(...indent(run.transcript.stderr, '[stderr]'))
  }
  for (const failure of failures) lines.push(`[remote] shard ${failure.shard.index}/${failure.shard.total} unplaced on ${failure.workerId}: ${failure.message}`)
  const red = input.runs.filter(run => run.exitCode !== 0 || run.timedOut)
  if (red.length === 0 && failures.length === 0) lines.push(`[remote] ${input.runs.length}/${input.runs.length} shards green`)
  else {
    const names = [
      ...red.map(run => `shard ${run.shard.index}/${run.shard.total} on ${run.workerId}`),
      ...failures.map(failure => `shard ${failure.shard.index}/${failure.shard.total} unplaced`),
    ]
    lines.push(`[remote] ${names.length} of ${input.runs.length + failures.length} shards red: ${names.join(', ')}`)
  }
  const failedExit = input.runs.find(run => run.exitCode !== 0)?.exitCode
  const exitCode = failedExit ?? (failures.length > 0 || red.length > 0 ? 1 : 0)
  return { exitCode, lines }
}

/**
 * Prefixes every complete line of one worker's stream, so N parallel shards stay distinguishable. A partial line waits
 * for its newline; `flush` emits it when the shard ends.
 */
export const prefixLines = <E, R>(input: { readonly prefix: string; readonly write: (text: string) => Effect.Effect<void, E, R> }) => {
  let pending = ''
  const emit = (lines: ReadonlyArray<string>) => (lines.length === 0 ? Effect.void : input.write(lines.map(line => `${input.prefix}${line}`).join('\n') + '\n'))
  return {
    write: (text: string) =>
      Effect.suspend(() => {
        pending += text
        const cut = pending.lastIndexOf('\n')
        if (cut === -1) return Effect.void
        const complete = pending.slice(0, cut).split('\n')
        pending = pending.slice(cut + 1)
        return emit(complete)
      }),
    flush: () =>
      Effect.suspend(() => {
        if (pending === '') return Effect.void
        const line = `${input.prefix}${pending}\n`
        pending = ''
        return input.write(line)
      }),
  }
}
