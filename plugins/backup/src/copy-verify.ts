/* oxlint-disable antislop/no-export-bag -- one seam: the fold, the mark it is measured against, the advice it gives and the name that opens a file alone belong to one check. */
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, type PlatformError } from 'effect'
import { SqlClient } from 'effect/sql'
import { BackupArchive } from './backup-archive.ts'
import { type CopyFailed, failed } from './copy-errors.ts'

/**
 * Works on a COPY only, never on a live database: moves the copied log into the copied file, then proves the file alone.
 *
 * Order, and nothing is removed before the last step:
 * 1. Count every table with the log in place. This connection stays open, so SQLite does not delete the log by itself.
 * 2. Move the log (`wal_checkpoint(PASSIVE)`): every frame must have been moved, and none that was committed when the
 *    copy began may be missing.
 * 3. Take the file's sha256, so a later change of it can be seen. Then open the file with `immutable=1`, which ignores the log beside it: same tables, same counts, SQLite's check is ok.
 * 4. Remove the log and the index of the copy.
 *
 * The names of the tables come from the database itself. The counts and the check run inside SQLite and end by
 * themselves, but they block this process, so no timer can cut them.
 */
export interface LogMark {
  readonly frames: number
  readonly moved: number
  readonly salt: string
}

/** What a person does with a copy that did not pass. No new backup is made while it is there. */
const NOT_VERIFIED =
  'The copy is kept and marked "not verified". Keep the older backups. Look at this copy, then move its folder away or delete it: until then no new backup is made.'

const open = (filename: string, readonly: boolean) =>
  Layer.build(SqlitePlatform.plain({ filename, readonly })).pipe(Effect.map(context => Context.get(context, SqlClient.SqlClient)))

/** The name that opens a file nobody writes to by itself: SQLite then ignores a log beside it and makes no index. */
export const aloneName = (file: string) => `file:${file.split('/').map(encodeURIComponent).join('/')}?immutable=1`

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`

/** Rows per table, shadow tables of virtual ones included; the virtual tables themselves hold no rows of their own. */
const countTables = Effect.fn('database copy count')(function* (sql: SqlClient.SqlClient) {
  const tables = yield* sql.unsafe<{ readonly name: string }>(
    "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'shadow') ORDER BY name",
  )

  return yield* Effect.forEach(tables, ({ name }) =>
    Effect.map(sql.unsafe<{ readonly rows: number }>(`SELECT count(*) AS rows FROM main.${quoted(name)}`), found => ({ name, rows: found[0]?.rows ?? -1 })),
  )
})

const schemaVersion = (sql: SqlClient.SqlClient) =>
  Effect.map(sql.unsafe<{ readonly schema_version: number }>('PRAGMA schema_version'), rows => rows[0]?.schema_version ?? -1)

export const foldAndVerify = (input: {
  readonly copy: string
  /** What the live log held when the copy began, and the name of the log that was copied. */
  readonly mark: LogMark
  readonly copiedSalt: string
  /** The schema version the reader saw: the copy may be newer, never older. */
  readonly schemaVersion: number
  readonly quick: boolean
  /**
   * Runs right before the log is moved into the copy, the first write to it. It fails when that folder is no longer the
   * caller's or the disk is too full for the log. The copy is then as it was copied.
   */
  readonly beforeFold: Effect.Effect<void, CopyFailed | PlatformError.PlatformError, FileSystem.FileSystem>
  /** Runs once, after the log was moved and before the long check: the caller reads the free space here. */
  readonly beforeCheck?: Effect.Effect<void>
  /** Runs right before the log and the index of the copy are removed: it fails when that folder is no longer the caller's. */
  readonly beforeRemoval?: Effect.Effect<void, CopyFailed, FileSystem.FileSystem>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const { mark } = input
    // Another log than the marked one is right only when all of the marked one was already in the database file.
    if (input.copiedSalt !== mark.salt && mark.moved !== mark.frames)
      return yield* failed(
        'log-replaced',
        `the copied log is not the one the copy began with, and ${mark.frames - mark.moved} of its frames were not in the database yet`,
        NOT_VERIFIED,
      )

    const before = yield* Effect.scoped(
      Effect.gen(function* () {
        const guard = yield* open(input.copy, true)
        const counts = yield* countTables(guard)
        const version = yield* schemaVersion(guard)
        if (version < input.schemaVersion)
          return yield* failed('copy-too-old', `schema version ${version}, but the reader saw ${input.schemaVersion}`, NOT_VERIFIED)
        // Counting may take minutes, so this is asked here and not before it.
        yield* input.beforeFold
        const moved = yield* Effect.scoped(
          Effect.gen(function* () {
            const writer = yield* open(input.copy, false)
            const [row] = yield* writer.unsafe<{ readonly busy: number; readonly log: number; readonly checkpointed: number }>('PRAGMA wal_checkpoint(PASSIVE)')

            return row
          }),
        )
        if (moved === undefined || moved.busy !== 0 || moved.log < 0 || moved.checkpointed !== moved.log)
          return yield* failed(
            'fold-incomplete',
            `SQLite moved ${moved?.checkpointed ?? 0} of ${moved?.log ?? 'an unknown number of'} log frames`,
            NOT_VERIFIED,
          )
        if (input.copiedSalt === mark.salt && moved.log < mark.frames)
          return yield* failed(
            'log-incomplete',
            `the copied log holds ${moved.log} frames, but ${mark.frames} were committed when the copy began`,
            NOT_VERIFIED,
          )

        return { counts, version, frames: moved.log }
      }),
    )

    yield* input.beforeCheck ?? Effect.void
    const sha256 = yield* BackupArchive.hash(fs.stream(input.copy, { chunkSize: BackupArchive.chunkSize }))

    const after = yield* Effect.scoped(
      Effect.gen(function* () {
        const alone = yield* open(aloneName(input.copy), true)
        const counts = yield* countTables(alone)
        const version = yield* schemaVersion(alone)
        const check = yield* alone.unsafe<Record<string, string>>(input.quick ? 'PRAGMA quick_check' : 'PRAGMA integrity_check')

        return { counts, version, check: check.map(row => String(Object.values(row)[0])).join('; ') }
      }),
    )
    if (after.check !== 'ok') return yield* failed('check-failed', `SQLite's check says: ${after.check.slice(0, 400)}`, NOT_VERIFIED)
    if (after.version !== before.version || JSON.stringify(after.counts) !== JSON.stringify(before.counts))
      return yield* failed('counts-differ', 'the file alone does not hold the same tables and rows as the file with its log', NOT_VERIFIED)

    yield* input.beforeRemoval ?? Effect.void
    // The file alone passed: only now may the log of the copy go. The index after it, because it describes the log.
    yield* fs.remove(`${input.copy}-wal`, { force: true })
    yield* fs.remove(`${input.copy}-shm`, { force: true })

    return { tables: after.counts.length, rows: after.counts.reduce((sum, table) => sum + table.rows, 0), frames: before.frames, sha256 }
  }).pipe(
    Effect.catchTags({
      SqlError: error => Effect.fail(failed('copy-unreadable', String(error.reason), NOT_VERIFIED)),
      PlatformError: error => Effect.fail(failed('copy-unreadable', error.message, NOT_VERIFIED)),
    }),
  )
