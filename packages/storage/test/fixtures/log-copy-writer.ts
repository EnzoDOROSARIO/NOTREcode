import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlitePlatform } from '../../src/platform-sqlite.ts'

/** Writes rows for as long as it lives and prints each id once it is stored. Its log is copied all the time, on the thread. */
const write = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY, body BLOB NOT NULL)`
  yield* Effect.gen(function* () {
    const rows = yield* sql<{ readonly id: number }>`INSERT INTO counter (body) VALUES (randomblob(12000)) RETURNING id`
    const [limit] = yield* sql<{ readonly wal_autocheckpoint: number }>`PRAGMA wal_autocheckpoint`
    yield* Console.log(`${rows[0]?.id} ${limit?.wal_autocheckpoint === 0 ? 'thread' : 'server'}`)
    // The connection answers at once, so without this the thread's `ready` is never heard.
    yield* Effect.yieldNow
  }).pipe(Effect.forever)
})

NodeRuntime.runMain(write.pipe(Effect.provide(SqlitePlatform.node({ filename: process.argv[2] ?? '', copyLogEvery: '1 millis', logCopy: 'thread' }))))
