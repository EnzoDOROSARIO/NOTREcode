import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Effect, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { emit, endFailed, option, stdinLines } from './copy-child.ts'
import { CopyFailed, failed } from './copy-errors.ts'

/**
 * The reader. It opens the database read only through SQLite, begins, and reads the schema table once: that takes the
 * snapshot. While it is held, SQLite may not restart the log, so everything the snapshot needs stays in the two files.
 * It ends on `release`, or when its stdin ends (its parent died), so a dead parent never leaves a read held.
 *
 * It opens no raw file: on POSIX systems closing any handle on the database drops all SQLite locks of the process.
 * It writes no page and no log frame. Like every SQLite reader it does set its lock marks in the `-shm` index.
 */
const hold = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const started = yield* Clock.currentTimeMillis
  yield* sql.unsafe('BEGIN')
  const [schema] = yield* sql.unsafe<{ readonly entries: number }>('SELECT count(*) AS entries FROM sqlite_schema')
  const [version] = yield* sql.unsafe<{ readonly schema_version: number }>('PRAGMA schema_version')
  yield* emit({ event: 'ready', pid: process.pid, entries: schema?.entries ?? 0, schemaVersion: version?.schema_version ?? 0 })
  yield* (yield* stdinLines).pipe(
    Stream.filter(line => line.trim() === 'release'),
    Stream.runHead,
  )
  yield* sql.unsafe('ROLLBACK')
  yield* emit({ event: 'held', ms: (yield* Clock.currentTimeMillis) - started })
})

/** `hold --database <file>` */
export const holdRead = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const database = option(args, 'database')
    if (database === undefined) return yield* failed('bad-option', '--database <file> is required', 'Start the backup with `notre backup create`.')
    yield* hold.pipe(Effect.provide(SqlitePlatform.plain({ filename: database, readonly: true })))
  }).pipe(
    Effect.catch(error =>
      endFailed(
        error instanceof CopyFailed
          ? { reason: error.reason, detail: error.detail, hint: error.hint }
          : { reason: 'hold-failed', detail: String(error), hint: 'The live server is unharmed. Start the backup again.' },
      ),
    ),
  )
