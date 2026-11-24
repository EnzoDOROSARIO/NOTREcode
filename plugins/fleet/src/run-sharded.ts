import { Deferred, Effect, Queue, Result } from 'effect'
import type { ShardEstimate, TestResult } from './contracts.ts'
import type { Coordinator } from './coordinator.ts'
import type { Snapshot } from './snapshot.ts'

interface PendingShard {
  readonly index: number
  readonly files: ReadonlyArray<string>
  readonly attempt: number
}

/**
 * Shards go into one queue that every synced worker pulls from. A shard whose lease expires goes back into the queue and
 * the next free worker takes it; if every worker is lost, whatever is left runs locally.
 */
export const runSharded = Effect.fn('fleet run-sharded')(function* (input: {
  readonly coordinator: Coordinator
  readonly snapshot: Snapshot
  readonly shards: ReadonlyArray<ShardEstimate>
  readonly runLocally: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<TestResult>>
}) {
  const coordinator = input.coordinator
  const workerIds = [...new Set(input.shards.map(shard => shard.workerId))]
  const syncResults = yield* Effect.forEach(workerIds, workerId => Effect.result(coordinator.syncSnapshot(workerId, input.snapshot)), {
    concurrency: 'unbounded',
  })
  const syncs = syncResults.filter(Result.isSuccess).map(result => result.success)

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
        coordinator.runShard({ workerId, snapshotId: input.snapshot.id, shard: shard.index, attempt: shard.attempt, files: shard.files }).pipe(
          Effect.match({
            onSuccess: results => {
              completed.set(shard.index, results)
              if (completed.size === input.shards.length) Deferred.doneUnsafe(allDone, Effect.void)
              return true
            },
            onFailure: () => {
              rescheduled += 1
              Queue.offerUnsafe(queue, { ...shard, attempt: shard.attempt + 1 })
              coordinator.record({ _tag: 'ShardRescheduled', fromWorkerId: workerId, shard: shard.index, attempt: shard.attempt + 1 })
              return false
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
  const localResults = leftovers.length === 0 ? [] : yield* input.runLocally(leftovers.flatMap(shard => shard.files))
  return {
    results: [...[...completed.values()].flat(), ...localResults],
    syncs,
    rescheduled,
    ranLocallyAfterLoss: leftovers.flatMap(shard => shard.files).length,
  }
})
