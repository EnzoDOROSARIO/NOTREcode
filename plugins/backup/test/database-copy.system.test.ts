import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Fiber, FileSystem, Path, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { BackupArchive } from '../src/backup-archive.ts'
import { BackupFailed, installationBackup, installationRestore } from '../src/backup-contracts.ts'
import { backupPlugin } from '../src/index.ts'
import { platform } from './harness.ts'

/**
 * The database copy runs in a child of its own (`copy-take.ts`), next to a live server that keeps writing. These cases
 * are cross-process: a real WAL database, a writer that commits while the copy is taken, and a real child. The cases
 * that need no child are `backup-keep-rule.test.ts`.
 */

const local = withInvocation(human('local'))

/** Rows the live database starts with; each insert is its own commit. */
const seeded = 300

interface Live {
  readonly home: string
  readonly dataDir: string
  readonly sqlite: string
}

const insert = (id: number) => Effect.flatMap(SqlClient.SqlClient, sql => sql`INSERT INTO rows_t (id, v) VALUES (${id}, ${`row ${id}`})`)

/**
 * A home with a live database of `seeded` rows, open in WAL mode while `use` runs, as a server keeps it: the connection
 * stays open, so the log file stays beside the database.
 */
const withLive = <A, E, R>(use: (live: Live) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // The home sits one level down, so an archive a test puts beside it goes away with the scratch folder.
    const home = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-copy-system-' }), 'home')
    const dataDir = path.join(home, 'data')
    const sqlite = path.join(dataDir, 'notrecode.sqlite')
    yield* fs.makeDirectory(dataDir, { recursive: true })

    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE rows_t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`
      yield* Effect.forEach(
        Array.from({ length: seeded }, (_, index) => index + 1),
        insert,
        { discard: true },
      )

      return yield* use({ home, dataDir, sqlite })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
  })

/** The sha256 of a file, so a test can prove a command left it alone. */
const hashOf = (fs: FileSystem.FileSystem, file: string) => BackupArchive.hash(fs.stream(file))

/** The live database and its log, as bytes. */
const liveBytes = (fs: FileSystem.FileSystem, sqlite: string) => Effect.all({ database: hashOf(fs, sqlite), log: hashOf(fs, `${sqlite}-wal`) })

/** The rows of a database file: how many there are and the highest id. */
const rowsOf = (sqlite: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [counted] = yield* sql<{ readonly n: number; readonly top: number }>`SELECT COUNT(*) AS n, MAX(id) AS top FROM rows_t`
    if (counted === undefined) return yield* Effect.die(`no count came back from ${sqlite}`)

    return counted
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))

describe('the database copy in its own child', () => {
  it.live(
    'a restored backup holds the rows of one moment while a writer goes on; the live database and its log are not changed by the command',
    () =>
      withLive(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])

          // Nothing writes during this command: the live database and its log keep their bytes.
          const quiet = path.join(home, '..', 'quiet.tar.gz')
          const before = yield* liveBytes(fs, sqlite)
          yield* kernel.invoke(installationBackup, { out: quiet }).pipe(local)
          assert.deepStrictEqual(yield* liveBytes(fs, sqlite), before, 'the command changed neither the database nor its log')
          yield* fs.remove(quiet)
          yield* fs.remove(`${quiet}.verified.json`)

          // While a writer commits one row at a time, the backup is taken from a copy made in the child.
          const archive = path.join(home, '..', 'busy.tar.gz')
          const writer = yield* Effect.forkChild(
            Effect.gen(function* () {
              let id = seeded
              yield* Effect.forever(
                Effect.suspend(() => {
                  id += 1

                  return insert(id)
                }),
              )
            }),
          )
          const written = yield* kernel.invoke(installationBackup, { out: archive }).pipe(local)
          yield* Fiber.interrupt(writer)
          assert.strictEqual(written.archive, archive)

          const copies = path.join(home, 'backups', 'copies')
          const folder = yield* fs.stat(copies)
          assert.strictEqual(Number(folder.mode) & 0o777, 0o700, 'the copies folder is for its owner alone')
          // The lock file stays for good: a backup that removed it could let two others start at once.
          assert.deepStrictEqual(yield* fs.readDirectory(copies), ['copy.lock'], 'no working copy is left behind')
          const lock = yield* fs.stat(path.join(copies, 'copy.lock'))
          assert.strictEqual(Number(lock.mode) & 0o777, 0o600, 'the lock is for its owner alone')
          const record = yield* fs.stat(`${archive}.verified.json`)
          assert.strictEqual(Number(record.mode) & 0o777, 0o600, 'the record is for its owner alone')

          // The restored rows are one unbroken run, from the first row to the last one it holds.
          // Restored into another home: into its own, the database would only be swapped in at the next start.
          const fresh = path.join(home, '..', 'restored')
          const plan = yield* kernel.invoke(installationRestore, { archive, home: fresh, confirm: true }).pipe(local)
          assert.isTrue(plan.applied)
          assert.isFalse(plan.database.atRestart, 'the restored database is in place now')
          const restored = yield* rowsOf(path.join(fresh, 'data', 'notrecode.sqlite'))
          const live = yield* rowsOf(sqlite)
          assert.strictEqual(restored.n, restored.top, 'the restored rows are unbroken from the first to the last')
          assert.isAtLeast(restored.n, seeded, 'the restored backup holds every row committed before it started')
          assert.isAtMost(restored.n, live.n, 'and no row that was not yet committed')
        }),
      ).pipe(Effect.scoped, Effect.provide(platform)),
    // Several real backups and restores, each with a child process and a WAL database: far more than the default 10 s.
    180_000,
  )

  it.live(
    'an unverified copy beside the new one stops the backup, names its folder, and leaves the verified backups and the copy as they are',
    () =>
      withLive(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])
          const verified = path.join(home, '..', 'verified.tar.gz')
          yield* kernel.invoke(installationBackup, { out: verified }).pipe(local)

          // A folder whose record never says "verified": what a copy that did not pass leaves for a person.
          const stuck = path.join(home, 'backups', 'copies', 'stuck-copy')
          yield* fs.makeDirectory(stuck, { recursive: true, mode: 0o700 })
          yield* fs.writeFileString(path.join(stuck, 'copy.json'), '{"state":"copying"}\n', { mode: 0o600 })
          const refused = path.join(home, '..', 'refused.tar.gz')
          const failure = yield* kernel.invoke(installationBackup, { out: refused }).pipe(local, Effect.flip)

          if (!Schema.is(BackupFailed)(failure)) assert.fail(`expected a typed BackupFailed, got ${String(failure)}`)
          assert.strictEqual(failure.reason, 'unverified-copy-waiting')
          assert.include(failure.message, 'stuck-copy', 'the error names the folder')
          assert.isFalse(yield* fs.exists(refused), 'no archive is made under the refused name')
          assert.isTrue(yield* fs.exists(verified), 'the verified backup stays')
          assert.isTrue(yield* fs.exists(path.join(stuck, 'copy.json')), 'the copy that did not pass stays')
        }),
      ).pipe(Effect.scoped, Effect.provide(platform)),
    // Two real backups and a refusal, each with a child process; far more than the default 10 s.
    120_000,
  )

  it.live(
    'a child that ends without an answer fails named copy-ended, leaves the live database unharmed, and keeps the older backups',
    () =>
      withLive(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })])
          const older = [path.join(home, '..', 'older-a.tar.gz'), path.join(home, '..', 'older-b.tar.gz')]
          for (const archive of older) yield* kernel.invoke(installationBackup, { out: archive }).pipe(local)
          const live = yield* liveBytes(fs, sqlite)

          // The copy's child is started as `nice …`. Here that command ends at once, so no answer ever comes.
          const real = yield* ChildProcessSpawner.ChildProcessSpawner
          const endsAtOnce = ChildProcessSpawner.make(command =>
            real.spawn(ChildProcess.isStandardCommand(command) && command.command === 'nice' ? ChildProcess.make('true') : command),
          )
          const target = path.join(home, '..', 'ended.tar.gz')
          const failure = yield* makeKernel([backupPlugin({ home, dataDir, sqlite, expose: false })]).pipe(
            Effect.flatMap(ended => ended.invoke(installationBackup, { out: target }).pipe(local, Effect.flip)),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, endsAtOnce),
          )

          if (!Schema.is(BackupFailed)(failure)) assert.fail(`expected a typed BackupFailed, got ${String(failure)}`)
          assert.strictEqual(failure.reason, 'copy-ended')
          assert.isFalse(yield* fs.exists(target), 'no archive is made')
          assert.deepStrictEqual(yield* liveBytes(fs, sqlite), live, 'the live database and its log are unharmed')
          for (const archive of older) assert.isTrue(yield* fs.exists(archive), `${archive} stays`)
        }),
      ).pipe(Effect.scoped, Effect.provide(platform)),
    // Three real backups; far more than the default 10 s.
    120_000,
  )
})
