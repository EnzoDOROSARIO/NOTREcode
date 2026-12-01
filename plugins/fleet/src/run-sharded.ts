import { Deferred, Effect, Queue, Result } from 'effect'
import type { ShardEstimate, TestResult } from './contracts.ts'
import type { Coordinator, LeaseExpired, WorkerUnavailable } from './coordinator.ts'
import type { Snapshot } from './snapshot.ts'

interface PendingShard {
  readonly index: number
  readonly files: ReadonlyArray<string>
  readonly attempt: number
}

type ShardRun<E> = Effect.Effect<ReadonlyArray<TestResult>, E>

/**
 * How each shard's execution runs. The default runs it as is; a durable run journals it (`activity('shard:<index>')`), so
 * a shard that committed before a coordinator restart returns its results instead of running again.
 */
export type ShardStep<E, R> = <E1>(index: number, run: ShardRun<E1>) => Effect.Effect<ReadonlyArray<TestResult>, E1 | E, R>

const isWorkerLoss = (error: unknown): error is LeaseExpired | WorkerUnavailable =>
  typeof error === 'object' && error !== null && '_tag' in error && (error._tag === 'LeaseExpired' || error._tag === 'WorkerUnavailable')

/**
 * Shards go into one queue that every synced worker pulls from. A shard whose lease expires goes back into the queue and
 * the next free worker takes it; if every worker is lost, whatever is left runs locally.
 */
export const runSharded = Effect.fn('fleet run-sharded')(function* <E = never, R = never>(input: {
  readonly coordinator: Coordinator
  readonly snapshot: Snapshot
  readonly shards: ReadonlyArray<ShardEstimate>
  readonly runLocally: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<TestResult>>
  /** Set by a durable run: leftovers then run locally shard by shard, through the same step. */
  readonly step?: ShardStep<E, R>
  /**
   * Workers connected now that may take shards whose planned worker is gone (a resumed run after a coordinator restart,
   * or a worker that left before the sync). At most one replacement per lost planned worker; leftovers run locally.
   */
  readonly replacements?: Effect.Effect<ReadonlyArray<string>>
  /** The installation's per-file argv template, carried to each worker with the shard; unset runs `node <file>`. */
  readonly testCommand?: ReadonlyArray<string> | undefined
}) {
  const coordinator = input.coordinator
  const step: ShardStep<E, R> = input.step ?? ((_, run) => run)
  const workerIds = [...new Set(input.shards.map(shard => shard.workerId))]
  const syncResults = yield* Effect.forEach(workerIds, workerId => Effect.result(coordinator.syncSnapshot(workerId, input.snapshot)), {
    concurrency: 'unbounded',
  })
  const planned = syncResults.filter(Result.isSuccess).map(result => result.success)
  const lost = workerIds.length - planned.length
  const candidates = lost === 0 || input.replacements === undefined ? [] : (yield* input.replacements).filter(workerId => !workerIds.includes(workerId))
  const replaced = yield* Effect.forEach(candidates.slice(0, lost), workerId => Effect.result(coordinator.syncSnapshot(workerId, input.snapshot)), {
    concurrency: 'unbounded',
  })
  const syncs = [...planned, ...replaced.filter(Result.isSuccess).map(result => result.success)]

  // A worker's materialized snapshot outlives the shard requests that used it: release it when this run ends, on
  // success, failure or cancel, and the worker deletes it once its last in-flight shard finishes.
  const release = Effect.forEach(syncs, sync => coordinator.releaseSnapshot(sync.workerId, input.snapshot.id), {
    concurrency: 'unbounded',
    discard: true,
  })
  return yield* Effect.ensuring(
    Effect.gen(function* () {
      // audit-justified unbounded-queue: holds at most the shards of this run (each retried once at a time), bounded where the list is built
      const queue = yield* Queue.unbounded<PendingShard>()
      Queue.offerAllUnsafe(
        queue,
        input.shards.map((shard, index) => ({ index, files: shard.files, attempt: 1 })),
      )
      const completed = new Map<number, ReadonlyArray<TestResult>>()
      const allDone = yield* Deferred.make<void>()
      if (input.shards.length === 0) Deferred.doneUnsafe(allDone, Effect.void)
      let rescheduled = 0

      const takeAndRun = (workerId: string) =>
        Queue.take(queue).pipe(
          Effect.flatMap(shard =>
            step(
              shard.index,
              coordinator.runShard({
                workerId,
                snapshotId: input.snapshot.id,
                shard: shard.index,
                attempt: shard.attempt,
                files: shard.files,
                command: input.testCommand,
              }),
            ).pipe(
              Effect.matchEffect({
                onSuccess: results =>
                  Effect.sync(() => {
                    completed.set(shard.index, results)
                    if (completed.size === input.shards.length) Deferred.doneUnsafe(allDone, Effect.void)
                    return true
                  }),
                onFailure: error => {
                  // Anything but a lost worker (a paused or cancelled durable run) ends the run instead of rescheduling.
                  if (!isWorkerLoss(error)) return Effect.fail(error)
                  rescheduled += 1
                  Queue.offerUnsafe(queue, { ...shard, attempt: shard.attempt + 1 })
                  coordinator.record({ _tag: 'ShardRescheduled', fromWorkerId: workerId, shard: shard.index, attempt: shard.attempt + 1 })
                  return Effect.succeed(false)
                },
              }),
            ),
          ),
        )
      const serveUntilLost = (workerId: string) => takeAndRun(workerId).pipe(Effect.repeat({ while: stillLive => stillLive }))

      yield* Effect.raceFirst(
        Deferred.await(allDone),
        Effect.forEach(syncs, sync => serveUntilLost(sync.workerId), { concurrency: 'unbounded', discard: true }),
      )
      const leftovers = yield* Queue.clear(queue)
      const leftoverFiles = leftovers.flatMap(shard => shard.files)
      const localResults =
        leftovers.length === 0
          ? []
          : input.step === undefined
            ? yield* input.runLocally(leftoverFiles)
            : (yield* Effect.forEach(leftovers, shard => step(shard.index, input.runLocally(shard.files)))).flat()
      return {
        results: [...[...completed.values()].flat(), ...localResults],
        syncs,
        rescheduled,
        ranLocallyAfterLoss: leftoverFiles.length,
      }
    }),
    release,
  )
})
