import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import type { IntegrationEntry, IntegrationStatus } from '../src/contracts.ts'
import { makeEntryStore, migrations } from '../src/store.ts'

type EntryStore = ReturnType<typeof makeEntryStore>

/** One queued entry of `target`, enqueued at `enqueuedAt`: insertion order is not queue order here. */
const entry = (id: string, target: string, enqueuedAt: number): IntegrationEntry => ({
  id,
  thread: 'thread',
  project: 'project',
  base: 'main',
  target,
  status: 'queued',
  attempts: 0,
  runId: null,
  description: null,
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  failedChecks: [],
  note: null,
})

/**
 * A store on its own connection to `filename`, migrated first: two store users are two connections on one real SQLite
 * file, which is what a second process has, not two handles over one client.
 */
const withConnection = <A, E>(filename: string, body: (store: EntryStore) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'integration-queue', migrations })
    return yield* body(makeEntryStore(sql))
  }).pipe(Effect.provide(SqlitePlatform.node({ filename })))

const ids = (entries: ReadonlyArray<IntegrationEntry>) => entries.map(current => current.id)

const settleLanded = (store: EntryStore, id: string, now: number) =>
  store.settle({ id, status: 'landed' satisfies IntegrationStatus, note: null, conflicts: [], checkRunId: null, now })

/**
 * The queue order is `(enqueued_at, rowid)`, so a claim of N is the N oldest entries in that order — never the order
 * SQLite happens to return an `UPDATE ... RETURNING` in, which is rowid order. And the `integration_batches` row is a
 * claim one target holds for the whole batch: the loser of the race must not be able to free it.
 */
describe('integration queue claim batches', () => {
  it.effect(
    'bounds and preserves queue order across real SQLite claim races, and keeps a live claim held by its winner',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claims-' })
        const filename = path.join(directory, 'integrations.db')
        const target = 'project#main'
        yield* withConnection(filename, winner =>
          withConnection(filename, loser =>
            Effect.gen(function* () {
              // Insertion order says nothing about priority: `alpha` lands first in the table and last in the queue.
              yield* winner.insert(entry('e-alpha', target, 200))
              yield* winner.insert(entry('e-bravo', target, 100))
              yield* winner.insert(entry('e-charlie', target, 200))
              yield* winner.insert(entry('e-delta', target, 300))
              yield* winner.insert(entry('e-echo', target, 150))

              const first = yield* winner.claimBatch(target, 3, 1_000)
              assert.deepStrictEqual(ids(first), ['e-bravo', 'e-echo', 'e-alpha'], 'the claim is the queue prefix, oldest first')
              assert.deepStrictEqual(
                first.map(current => current.status),
                ['running', 'running', 'running'],
              )
              assert.deepStrictEqual(
                first.map(current => current.attempts),
                [1, 1, 1],
                'a claim spends one attempt per row it selected',
              )

              // The loser of the race: an empty claim, then the cleanup the pump does on an empty claim.
              assert.deepStrictEqual(ids(yield* loser.claimBatch(target, 3, 1_001)), [], 'a second claim of a held target is empty')
              yield* loser.releaseBatch(target)
              assert.deepStrictEqual(ids(yield* loser.claimBatch(target, 3, 1_002)), [], 'an empty claim never releases the batch its winner is running')
              assert.deepStrictEqual(ids(yield* winner.running()), ['e-bravo', 'e-echo', 'e-alpha'])

              // Another target is its own batch: the per-target claim never serializes the whole queue.
              yield* loser.insert(entry('e-foxtrot', 'project#release', 120))
              assert.deepStrictEqual(ids(yield* loser.claimBatch('project#release', 4, 1_003)), ['e-foxtrot'])

              // The batch settled: the release frees the target and the next claim takes the rest, in queue order.
              for (const id of ['e-bravo', 'e-echo', 'e-alpha']) yield* settleLanded(winner, id, 1_100)
              yield* winner.releaseBatch(target)
              const rest = yield* winner.claimBatch(target, 3, 1_200)
              assert.deepStrictEqual(ids(rest), ['e-charlie', 'e-delta'])
              assert.deepStrictEqual(
                rest.map(current => current.attempts),
                [1, 1],
                'the second claim spends one attempt on each row it selected, and no more',
              )
            }),
          ),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.effect(
    'releases only the claims nothing renews: an orphaned target frees up, a target still running keeps its batch',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claims-stale-' })
        const filename = path.join(directory, 'integrations.db')
        yield* withConnection(filename, store =>
          Effect.gen(function* () {
            yield* store.insert(entry('e-orphan', 'project#orphan', 100))
            yield* store.insert(entry('e-live', 'project#live', 110))
            yield* store.claimBatch('project#orphan', 1, 1_000)
            yield* store.claimBatch('project#live', 1, 1_000)
            // The orphan's landing settled, so nothing renews its claim; the live target still runs the entry it claimed.
            yield* settleLanded(store, 'e-orphan', 1_100)
            yield* store.releaseStale()
            assert.isUndefined(yield* store.claimOf('project#orphan'), 'a claim nothing renews is released at boot')
            assert.strictEqual((yield* store.claimOf('project#live'))?.target, 'project#live', 'a claim a running entry holds stays')
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
