import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { backupPlugin } from '@notrecode/backup'
import { installationBackup, installationRecentBackup, installationRestore } from '@notrecode/backup/contracts'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { LkgData } from '../src/lkg/data.ts'

/**
 * New rows stay in SQLite's log until they are copied into the database file, up to 32 MB or 30 seconds of them. Each
 * way NOTREcode copies a live database has to bring them along, or a restore would lose the newest work.
 */

const local = withInvocation(human('local'))

/** Far more than one page of rows, so a copy that stops early is seen too. */
const loggedRows = 5_000

/** What a database file holds: rows written before the last copy of the log, and rows written after it. */
const rowsIn = (filename: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [counted] = yield* sql<{
      readonly copied: number
      readonly logged: number
    }>`SELECT count(*) FILTER (WHERE place = 'copied') AS copied, count(*) FILTER (WHERE place = 'logged') AS logged FROM notes`
    const [checked] = yield* sql<{ readonly integrity_check: string }>`PRAGMA integrity_check`

    return { copied: counted?.copied, logged: counted?.logged, integrity: checked?.integrity_check }
  }).pipe(Effect.provide(SqlitePlatform.node({ filename, readonly: true })))

const everyRow = { copied: 1, logged: loggedRows, integrity: 'ok' }

describe('a copy of the database while its newest rows are only in the log', () => {
  it.live(
    'a backup, the backup child and the last-known-good snapshot each bring them back',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backup-log-' })
        const home = path.join(root, 'home')
        const dataDir = path.join(home, 'data')
        const sqlite = path.join(dataDir, 'notrecode.sqlite')
        yield* fs.makeDirectory(dataDir, { recursive: true })
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`CREATE TABLE notes (place TEXT NOT NULL, body BLOB NOT NULL)`
          yield* sql`INSERT INTO notes VALUES ('copied', randomblob(200))`
          yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`
          yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${loggedRows}) INSERT INTO notes SELECT 'logged', randomblob(200) FROM n`
          /** The database file without its log, as a plain file copy would take it. */
          const fileAlone = (name: string) =>
            Effect.gen(function* () {
              const copy = path.join(root, `${name}.sqlite`)
              yield* fs.copyFile(sqlite, copy)

              return yield* rowsIn(copy)
            })
          const withoutLog = { ...everyRow, logged: 0 }
          assert.deepStrictEqual(yield* fileAlone('before'), withoutLog, 'the new rows are only in the log')

          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false, gate: { every: '2 millis' } })])
          const restored = (archive: string, name: string) =>
            Effect.gen(function* () {
              const target = path.join(root, name)
              const plan = yield* kernel.invoke(installationRestore, { archive, home: target, confirm: true }).pipe(local)
              assert.isTrue(plan.database.target.startsWith(target), 'restored into the scratch folder')

              return yield* rowsIn(plan.database.target)
            })

          // The child first: it takes a new archive only while no recent one exists.
          const byChild = yield* kernel.invoke(installationRecentBackup, { maxAgeHours: 24 }).pipe(local)
          assert.isTrue(byChild.taken)
          assert.strictEqual(path.dirname(byChild.archive), path.join(home, 'backups', 'gate'))
          const byHand = yield* kernel.invoke(installationBackup, {}).pipe(local)
          const snapshot = path.join(root, 'last-known-good', 'notrecode.sqlite')
          yield* LkgData.snapshotDatabase({ from: sqlite, to: snapshot })
          assert.deepStrictEqual(yield* fileAlone('after'), withoutLog, 'no copy moved the rows out of the log first')

          assert.deepStrictEqual(yield* restored(byHand.archive, 'from-backup'), everyRow, 'notre backup create')
          assert.deepStrictEqual(yield* restored(byChild.archive, 'from-child'), everyRow, 'the backup child')
          assert.deepStrictEqual(yield* rowsIn(snapshot), everyRow, 'the last-known-good snapshot')
          // The log is copied back every 30 s: on a slow host that would end the case this test is about.
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite, copyLogEvery: '1 hour' })))
      }).pipe(Effect.provide(NodeServices.layer)),
    // Two real archives, one of them in a child process that starts under `nice -n 19`.
    60_000,
  )
})
