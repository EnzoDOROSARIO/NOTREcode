import { Effect, FileSystem } from 'effect'

/**
 * The bytes a SQLite database takes on disk: its file and its `-wal` log. New rows stay in the log until SQLite copies
 * them back (every 8,000 pages or 30 seconds), so the file alone can read tens of megabytes short. A database with no
 * log is its file; a missing file is the caller's error.
 */
export const databaseSize = Effect.fnUntraced(function* (sqlite: string) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* fs.stat(sqlite)
  const log = yield* fs.stat(`${sqlite}-wal`).pipe(
    Effect.map(info => Number(info.size)),
    Effect.catchIf(
      error => error.reason._tag === 'NotFound',
      () => Effect.succeed(0),
    ),
  )

  return Number(file.size) + log
})
