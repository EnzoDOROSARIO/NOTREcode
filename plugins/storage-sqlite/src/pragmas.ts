import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqliteSynchronous } from '@maocode/storage/settings'

/**
 * Foreign keys are off by default in SQLite; plugins that declare them expect them enforced.
 *
 * `synchronous`: the client opens the file in WAL mode, where FULL syncs the log on every commit and NORMAL only at
 * checkpoints. NORMAL (the default) loses nothing on a crash of this process and never corrupts the file; an OS crash or
 * power loss can roll back the last commits before a checkpoint. FULL put an fsync on every autocommit write, including
 * each streamed agent event on the bus (`bench/steady-state/README.md`).
 */
export const withPragmas = <E, R>(client: Layer.Layer<SqlClient.SqlClient, E, R>, synchronous: SqliteSynchronous = 'normal') =>
  Layer.provideMerge(
    Layer.effectDiscard(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
        Effect.andThen(sql`PRAGMA foreign_keys = ON`, synchronous === 'full' ? sql`PRAGMA synchronous = FULL` : sql`PRAGMA synchronous = NORMAL`),
      ),
    ),
    client,
  )
