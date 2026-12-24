import { Clock, type Duration, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import type { StorageDriver, StorageOpenOptions } from './index.ts'
import { StatementCounts, type StatementObserver } from './statement-counts.ts'

/**
 * Copies the log into the database every `every`, which forces it to the disk: a power cut then loses about that much at
 * most, however slowly the log fills. SQLite does nothing when no commit is waiting, so an idle database writes nothing.
 * On the real clock, because the limit is about real power cuts: a test that moves its clock by a year would run this a
 * million times. A copy that fails is tried again at the next turn, and by the size limit.
 */
const copyLog = (sql: SqlClient.SqlClient, every: Duration.Input) =>
  Effect.sleep(every).pipe(
    Effect.andThen(Effect.ignore(sql`PRAGMA wal_checkpoint(PASSIVE)`)),
    Effect.forever,
    Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
  )

/**
 * Foreign keys are off by default in SQLite; plugins that declare them expect them enforced.
 *
 * `synchronous`: the client opens the file in WAL mode, where FULL syncs the log on every commit and NORMAL only at
 * checkpoints. NORMAL (the default) loses nothing on a crash of this process and never corrupts the file; an OS crash or
 * power loss can roll back the last commits before a checkpoint. FULL put an fsync on every autocommit write, including
 * each streamed agent event on the bus (`verification/bench/steady-state/README.md`).
 *
 * `journal_size_limit`: SQLite never shrinks the WAL file on its own, so one burst of writes while readers held back the
 * checkpoint left a home's log at 4 GB for good. With a limit, the first write after a checkpoint truncates it back.
 * The limit is 64 MiB.
 *
 * `wal_autocheckpoint`: a checkpoint writes each page changed since the last one back to its scattered place, and macOS
 * writes at least 16 KB for each 4 KB page. SQLite's 1000 pages did that some 18 times a minute on a busy server. With
 * 8000 (a 32 MB log) a page changed often goes back once: the same 8,000 commits wrote 264 MB instead of 538 MB, and
 * took half the time (m1 mini, 2026-12-24). `copyLog` adds a limit of 30 s. With both, 60 commits a second cost 126 MB a
 * minute instead of 234, and 10 a second about the same as before (33 and 30).
 */
const withPragmas = <E, R>(client: Layer.Layer<SqlClient.SqlClient, E, R>, options: StorageOpenOptions) =>
  Layer.provideMerge(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`PRAGMA foreign_keys = ON`
        yield* options.synchronous === 'full' ? sql`PRAGMA synchronous = FULL` : sql`PRAGMA synchronous = NORMAL`
        yield* sql`PRAGMA journal_size_limit = 67108864`
        yield* sql`PRAGMA wal_autocheckpoint = 8000`
        // FULL has every commit on the disk already, and a read-only connection cannot copy.
        if (options.synchronous !== 'full' && options.readonly !== true) yield* Effect.forkScoped(copyLog(sql, options.copyLogEvery ?? '30 seconds'))
      }),
    ),
    client,
  )

/** SQLite on Bun (bun:sqlite). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses. */
const bun = (options: StorageOpenOptions) =>
  Layer.unwrap(
    Effect.promise(() => import('@effect/sql-sqlite-bun')).pipe(
      Effect.map(module =>
        withPragmas(module.SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds', readonly: options.readonly }), options),
      ),
    ),
  )

/**
 * SQLite on Node (`node:sqlite` underneath): WAL, foreign keys on. `node:sqlite` waits for another process's lock
 * synchronously, blocking the event loop, so each wait is cut at 5 ms and the write retried with sleeps in between for
 * `busyWait` (15 s by default): a successor serve's migrations once held the lock 20 s, and the old serve froze 5 s per
 * write before failing. The connection is free during those sleeps: reads answer while a write waits.
 *
 * Each statement can be counted (`StatementCounts`), which this driver alone offers: the client reports it from inside.
 */
const node = (options: StorageOpenOptions) =>
  Layer.unwrap(
    Effect.promise(() => import('@effect/sql-sqlite-node')).pipe(
      Effect.map(module => {
        const statements: StatementObserver = { record: undefined }
        const client = module.SqliteClient.layer({
          filename: options.filename,
          busyTimeout: '5 millis',
          busyRetry: options.busyWait ?? '15 seconds',
          readonly: options.readonly,
          statements,
        })
        const observed = Layer.effectDiscard(Effect.map(SqlClient.SqlClient, sql => StatementCounts.observe(sql, statements)))

        return withPragmas(Layer.provideMerge(observed, client), options)
      }),
    ),
  )

/**
 * The SQLite driver this process opens, imported on demand so neither platform loads the other's: `bun:sqlite` under Bun,
 * `node:sqlite` under Node. Bun's `node:sqlite` is built with `SQLITE_OMIT_LOAD_EXTENSION` and refuses the `allowExtension`
 * option the Node driver always passes, so a Bun process that opened through the Node driver died with `Failed to open
 * database` before its first query (a compiled `notre`'s core profile, and its supervisor daemon, both ran as a Bun binary).
 */
const platformSqlite = (options: StorageOpenOptions) => ('Bun' in globalThis ? bun(options) : node(options))

/**
 * SQLite's driver layers, on their own entry so the storage contract (`@notrecode/storage`) names no database client. The
 * last-known-good fallback opens a database through them while the plugin layer may be broken, and the default driver
 * below is the same layers, so the two cannot drift on the pragmas or on which client each platform gets. `readonly`
 * never writes the file.
 */
export class SqlitePlatform {
  /** The driver for this process: `bun:sqlite` under Bun, `node:sqlite` under Node. */
  static readonly open = platformSqlite
  static readonly bun = bun
  static readonly node = node
}

/**
 * SQLite as a storage driver: the database this platform opens, with WAL, foreign keys on and the
 * `storage.sqlite.synchronous` mode. The default driver (`storage.driver` unset). A Durable Object's own storage is not a
 * file, so it opens through `@notrecode/storage/durable-object` instead.
 */
export const sqliteDriver: StorageDriver = { id: 'sqlite', open: SqlitePlatform.open }
