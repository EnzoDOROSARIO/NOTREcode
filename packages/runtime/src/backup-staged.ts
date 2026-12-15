import { stagedDatabase } from '@notrecode/runtime-contracts/backup'
import { Effect, FileSystem } from 'effect'

/**
 * Swaps in a database `installation.restore` staged for this home's open database. Runs at boot before SQLite opens;
 * the previous database's WAL is dropped with it, since it belongs to the replaced file. Kept apart from `backup.ts` so
 * every boot pays for this check only, not for the archive code.
 *
 * Backup composition kept in the runtime (ownership round 2, S4): the swap runs before SQLite opens and on a build that
 * does not ship the backup package, so it cannot be the plugin's.
 */
export const applyStagedRestore = Effect.fn('installation restore staged')(function* (sqlite: string) {
  const fs = yield* FileSystem.FileSystem
  const staged = stagedDatabase(sqlite)
  if (!(yield* fs.exists(staged).pipe(Effect.orElseSucceed(() => false)))) return false
  yield* Effect.forEach([`${sqlite}-wal`, `${sqlite}-shm`], file => fs.remove(file, { force: true }), { discard: true })
  yield* fs.rename(staged, sqlite)
  yield* Effect.logInfo(`restored database swapped in: ${sqlite}`)

  return true
})
