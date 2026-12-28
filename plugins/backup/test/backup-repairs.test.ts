import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, FileSystem, Option, Path, Queue, Sink, Stdio, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { InstallationBackup } from '../src/backup.ts'
import { copyBytes } from '../src/copy-bytes.ts'
import { failed } from '../src/copy-errors.ts'
import { identityOf } from '../src/copy-folder.ts'
import { takeCopy } from '../src/copy-take.ts'
import { foldAndVerify } from '../src/copy-verify.ts'
import { Gate, type GateAttempt, recordName } from '../src/gate-backup.ts'
import { platform } from './harness.ts'

interface Dirs {
  readonly home: string
  readonly dataDir: string
  readonly sqlite: string
  readonly backups: string
  readonly gate: string
  readonly record: string
}

/** A home with a live database of twenty rows; `use` runs with the database open as a server keeps it. */
const withHome = <A, E, R>(use: (dirs: Dirs) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backup-repairs-' })
    const dataDir = path.join(home, 'data')
    const backups = path.join(home, 'backups')
    const gate = path.join(backups, 'gate')
    const sqlite = path.join(dataDir, 'notrecode.sqlite')
    yield* fs.makeDirectory(dataDir, { recursive: true })

    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE rows_t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`
      yield* Effect.forEach(
        Array.from({ length: 20 }, (_, index) => index + 1),
        id => sql`INSERT INTO rows_t (id, v) VALUES (${id}, ${`row ${id}`})`,
        { discard: true },
      )

      return yield* use({ home, dataDir, sqlite, backups, gate, record: path.join(gate, recordName) })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
  }).pipe(Effect.scoped)

/** Writes `<archive>.verified.json` dated `createdAt`, with the archive's mtime pinned to the same moment. */
const verifiedRecord = (archive: string, createdAt: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const size = Number((yield* fs.stat(archive)).size)
    const pinned = new Date(createdAt)
    yield* fs.utimes(archive, pinned, pinned)
    yield* fs.writeFileString(
      `${archive}.verified.json`,
      `${JSON.stringify({ createdAt, sha256: 'b'.repeat(64), bytes: size, mtime: createdAt, check: 'full' })}\n`,
    )
  })

const attemptAt = (fields: Partial<GateAttempt> & Pick<GateAttempt, 'phase' | 'pid' | 'startedAt'>): GateAttempt => ({
  archive: '',
  scratch: [],
  ...fields,
})

/** Runs one of the copy commands in this process and answers with every line it printed. Its caller never goes away. */
const linesOf = <E, R>(command: Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const said = yield* Queue.unbounded<string>()
    const stdio = Stdio.layerTest({
      args: Effect.succeed([]),
      stdin: Stream.never,
      stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(said, String(chunk))),
    })
    const { exitCode } = process
    yield* command.pipe(Effect.provide(stdio))
    // A command that fails sets the exit code of its process, which here is the test runner's.
    process.exitCode = exitCode

    return (yield* Queue.clear(said)).join('')
  })

/** A log index as SQLite writes it: two equal headers, a known version, `frames` in the log and all of them moved. */
const logIndex = (frames: number) => {
  const bytes = new Uint8Array(136)
  const view = new DataView(bytes.buffer)
  for (const at of [0, 48]) {
    view.setUint32(at, 3_007_000, true)
    view.setUint8(at + 12, 1)
    view.setUint32(at + 16, frames, true)
  }
  view.setUint32(96, frames, true)

  return bytes
}

const hour = 3_600_000
const now = Date.parse('2026-12-01T00:00:00Z')

describe('the repairs of the backup, unit', () => {
  it.effect(
    'the archive is synced before its rename, and its folder is synced before an older backup is removed',
    () =>
      withHome(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* TestClock.setTime(now)
          const ask = () =>
            InstallationBackup.recent({
              home,
              dataDir,
              sqlite,
              maxAgeMillis: 24 * hour,
              alive: () => Effect.succeed(false),
              freeBytes: () => Effect.succeed(10_000_000_000),
            })
          // Two backups first, with no spy: the third one is the one that removes an older backup.
          yield* TestClock.adjust('25 hours')
          yield* ask()
          yield* TestClock.adjust('25 hours')
          yield* ask()

          // Guard proved: an archive is synced before it is renamed, and its folder is synced before an older one is removed.
          const events: Array<string> = []
          const real = yield* FileSystem.FileSystem
          const spy: FileSystem.FileSystem = {
            ...real,
            rename: (from, to) =>
              Effect.andThen(
                Effect.sync(() => events.push(`rename ${to}`)),
                real.rename(from, to),
              ),
            remove: (file, options) =>
              Effect.andThen(
                Effect.sync(() => events.push(`remove ${file}`)),
                real.remove(file, options),
              ),
            open: (file, options) =>
              real.open(file, options).pipe(
                Effect.map(handle => ({
                  ...handle,
                  sync: Effect.andThen(
                    Effect.sync(() => events.push(`sync ${file}`)),
                    handle.sync,
                  ),
                })),
              ),
          }
          yield* TestClock.adjust('25 hours')
          const third = yield* ask().pipe(Effect.provideService(FileSystem.FileSystem, spy))
          assert.isTrue(third.taken)
          const removed = events.filter(event => event.startsWith('remove ') && event.endsWith('.tar.gz'))
          assert.lengthOf(removed, 1, 'the oldest verified backup is removed once')
          const victim = removed[0]?.slice('remove '.length) ?? ''
          assert.notStrictEqual(victim, third.archive, 'the new backup is not the one removed')

          const renamed = events.findIndex(event => event === `rename ${third.archive}`)
          const archiveSynced = events.findIndex(event => event.startsWith('sync ') && event.endsWith('.tar.gz'))
          const folderSynced = events.findIndex(event => event === `sync ${path.dirname(victim)}`)
          const removal = events.findIndex(event => event === `remove ${victim}`)
          assert.isAtLeast(renamed, 0, 'the new archive was renamed into place')
          assert.isAtLeast(archiveSynced, 0, 'the archive file is synced')
          assert.isBelow(archiveSynced, renamed, 'the archive file is synced before its rename')
          assert.isAbove(folderSynced, renamed, 'the folder is synced after the rename')
          assert.isBelow(folderSynced, removal, 'the folder is synced before the older backup is removed')
          assert.isTrue(yield* fs.exists(third.archive))
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    "a verified backup recorded in the future is not today's: a new one is taken, and the newest verified backup does not name it",
    () =>
      withHome(({ home, dataDir, sqlite, backups }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* TestClock.setTime(now)
          // Guard proved: a backup dated after now + the clock slack is not young, so the gate takes a new one.
          const futureMs = Date.parse('2027-01-01T00:00:00Z')
          const future = path.join(backups, 'notrecode-20270101T000000Z.tar.gz')
          yield* fs.makeDirectory(backups, { recursive: true })
          yield* fs.writeFileString(future, 'an archive dated in the future')
          yield* verifiedRecord(future, futureMs)

          const taken = yield* InstallationBackup.recent({
            home,
            dataDir,
            sqlite,
            maxAgeMillis: 24 * hour,
            alive: () => Effect.succeed(false),
            freeBytes: () => Effect.succeed(10_000_000_000),
          })
          assert.isTrue(taken.taken, 'a future-dated backup does not stop a new one')

          // Guard proved: the newest verified backup ignores a backup dated after now.
          const newest = yield* InstallationBackup.newestVerified(home)
          assert.notInclude(JSON.stringify(newest ?? null), '20270101T000000Z', 'the future backup is not the newest verified one')
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'a cut dated in the future does not stop the gate backup',
    () =>
      withHome(({ home, dataDir, sqlite, gate, record }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* TestClock.setTime(now)
          yield* fs.makeDirectory(gate, { recursive: true })
          // Guard proved: a cut more than the clock slack ahead is not a wait the gate may honour.
          yield* Gate.writeState(record, { cut: { at: now + 30 * 24 * hour, attempts: 1 } })

          const taken = yield* InstallationBackup.recent({
            home,
            dataDir,
            sqlite,
            maxAgeMillis: 24 * hour,
            alive: () => Effect.succeed(false),
            freeBytes: () => Effect.succeed(10_000_000_000),
          })
          assert.isTrue(taken.taken, 'the gate backup runs; the future cut does not pace it')
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'a claim dated in the future does not stop the gate backup',
    () =>
      withHome(({ home, dataDir, sqlite, gate, record }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* TestClock.setTime(now)
          yield* fs.makeDirectory(gate, { recursive: true })
          // Guard proved: a claim whose start lies in the future is not a live attempt another ask must join.
          yield* Gate.writeAttempt(record, attemptAt({ phase: 'claiming', pid: 4242, startedAt: now + 30 * 24 * hour }))

          const ask = () =>
            InstallationBackup.recent({
              home,
              dataDir,
              sqlite,
              maxAgeMillis: 24 * hour,
              alive: () => Effect.succeed(false),
              freeBytes: () => Effect.succeed(10_000_000_000),
            })

          // The first ask does not join the dead claim: the gate backup was cut once, so it answers with the pause.
          const refused = yield* Effect.flip(ask())
          const message = String(refused.message)
          assert.include(message, 'the gate backup was cut once', 'the first ask says the gate backup was cut once')
          assert.include(message, 'next attempt is in 10 min', 'the first ask names the ten-minute pause')

          yield* TestClock.adjust('10 minutes')
          const taken = yield* ask()
          assert.isTrue(taken.taken, 'after the pause the next ask takes a backup')
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'one byte of the snapshot changed after its check and before the archive is written: ArchiveInvalid, nothing is named verified, older backups stay',
    () =>
      withHome(({ home, sqlite, backups }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* TestClock.setTime(now)
          yield* fs.makeDirectory(backups, { recursive: true })
          const older = path.join(backups, 'notrecode-20261101T000000Z.tar.gz')
          yield* fs.writeFileString(older, 'an older archive')
          yield* verifiedRecord(older, Date.parse('2026-11-01T00:00:00Z'))
          const before = yield* fs.readDirectory(backups).pipe(Effect.map(names => names.toSorted()))
          const out = path.join(backups, 'notrecode-20261201T000000Z.tar.gz')

          // Guard proved: the archive's check compares the bytes it writes with the digest the manifest took from the copy.
          const failure = yield* InstallationBackup.backup({
            home,
            dataDir: path.dirname(sqlite),
            sqlite,
            input: { out },
            measure: snapshot =>
              Effect.gen(function* () {
                const bytes = yield* fs.readFile(snapshot)
                const last = bytes.length - 1
                bytes[last] = (bytes[last] ?? 0) ^ 0xff
                yield* fs.writeFile(snapshot, bytes)
              }).pipe(Effect.orDie),
          }).pipe(Effect.flip)

          assert.strictEqual(failure._tag, 'ArchiveInvalid')
          assert.isFalse(yield* fs.exists(out), 'no archive took the name')
          assert.isFalse(yield* fs.exists(`${out}.verified.json`), 'no record names it verified')
          assert.isTrue(yield* fs.exists(older), 'the older backup stays')
          assert.deepStrictEqual(
            yield* fs.readDirectory(backups).pipe(Effect.map(names => names.toSorted())),
            before,
            'the backups folder is as it was: no staged file is left behind',
          )
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'a gate backup whose child never ends is reported as still being written, and its record is left as the child wrote it',
    () =>
      withHome(({ home, dataDir, sqlite, record }) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(now)
          const launched = yield* Deferred.make<void>()
          const outcome = yield* Deferred.make<{ readonly message: string }>()
          yield* Effect.forkChild(
            InstallationBackup.recent({
              home,
              dataDir,
              sqlite,
              maxAgeMillis: 24 * hour,
              alive: () => Effect.succeed(true),
              freeBytes: () => Effect.succeed(10_000_000_000),
              gate: { every: '1 millis', waitFor: '1 minute' },
              launcher: {
                launch: () => Effect.andThen(Deferred.succeed(launched, undefined), Effect.succeed({ pid: 4242, exitCode: Effect.never })),
              },
            }).pipe(
              Effect.flip,
              Effect.flatMap(failure => Deferred.succeed(outcome, failure)),
            ),
          )
          yield* Deferred.await(launched)
          // Guard proved: the wait for the child's end is bounded, and its timeout names the pid that still writes.
          // The timeout's clock is registered after the launch returns, so the clock moves until the attempt ends.
          let ended = false
          for (let step = 0; step < 100 && !ended; step++) {
            yield* TestClock.adjust('1 minute')
            yield* Effect.yieldNow
            ended = yield* Deferred.isDone(outcome)
          }
          assert.isTrue(ended, 'the attempt ends once its wait is over')
          const failure = yield* Deferred.await(outcome)
          assert.include(failure.message, 'is still being written by the gate backup pid 4242')

          // The fake has no kill: the record shows the claim the server wrote, and no cut was counted for a child still alive.
          const state = yield* Gate.readState(record)
          assert.strictEqual(state?.attempt?.phase, 'claiming')
          assert.strictEqual(state?.attempt?.pid, process.pid)
          assert.isUndefined(state?.cut)
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'the backups folder and the gate folder are 0700, and the gate record is 0600',
    () =>
      withHome(({ home, dataDir, sqlite, backups, gate, record }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* TestClock.setTime(now)
          const modes: Array<{ readonly name: string; readonly mode: number }> = []
          // What the code asks for counts, not only what the disk shows: a host with a strict umask makes everything private.
          const asked: Array<string> = []
          const spy: FileSystem.FileSystem = {
            ...fs,
            makeDirectory: (folder, options) =>
              Effect.andThen(
                Effect.sync(() => asked.push(`${folder} ${(options?.mode ?? 0o777).toString(8)}`)),
                fs.makeDirectory(folder, options),
              ),
            writeFileString: (file, data, options) =>
              Effect.andThen(
                Effect.sync(() => asked.push(`${file} ${(options?.mode ?? 0o666).toString(8)}`)),
                fs.writeFileString(file, data, options),
              ),
          }
          const modeOf = (file: string) => Effect.map(fs.stat(file), stat => Number(stat.mode) & 0o777)
          // Guard proved: the folders the backup writes into are private, and the record that names the attempt is too.
          yield* InstallationBackup.recent({
            home,
            dataDir,
            sqlite,
            maxAgeMillis: 24 * hour,
            alive: () => Effect.succeed(true),
            freeBytes: () => Effect.succeed(10_000_000_000),
            gate: { every: '1 millis', waitFor: '1 minute' },
            launcher: {
              launch: () =>
                Effect.gen(function* () {
                  modes.push({ name: 'backups', mode: yield* modeOf(backups) })
                  modes.push({ name: 'gate', mode: yield* modeOf(gate) })
                  modes.push({ name: 'record', mode: yield* modeOf(record) })

                  return { pid: 4242, exitCode: Effect.succeed(1) }
                }),
            },
          }).pipe(Effect.provideService(FileSystem.FileSystem, spy), Effect.flip)

          assert.deepStrictEqual([...new Set(asked)].toSorted(), [`${gate} 700`, `${record} 600`], 'the rights are asked for as each is made')
          assert.deepStrictEqual(
            modes,
            [
              { name: 'backups', mode: 0o700 },
              { name: 'gate', mode: 0o700 },
              { name: 'record', mode: 0o600 },
            ],
            'the modes the child sees when it starts',
          )
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'the look before the log is moved refuses: the copy and its log are byte for byte as they were copied',
    () =>
      withHome(({ home, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const copy = path.join(home, 'copy.sqlite')
          yield* fs.copyFile(sqlite, copy)
          yield* fs.copyFile(`${sqlite}-wal`, `${copy}-wal`)
          const bytes = () => Effect.all([fs.readFile(copy), fs.readFile(`${copy}-wal`)])
          const before = yield* bytes()
          assert.isAbove(before[1].length, 0, 'the copied log holds something to move')

          // Guard proved: the caller is asked before the first write to the copy, and not only before its log is removed.
          const failure = yield* foldAndVerify({
            copy,
            mark: { frames: 0, moved: 0, salt: 'one' },
            copiedSalt: 'one',
            schemaVersion: 0,
            quick: true,
            beforeFold: failed('folder-swapped', 'not ours any more', 'Look at it.'),
          }).pipe(Effect.flip)
          assert.strictEqual(failure.reason, 'folder-swapped')
          assert.deepStrictEqual(yield* bytes(), before)
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'a link to the live folder put in place of the new folder right after it was made: folder-swapped, and the live folder is as it was',
    () =>
      withHome(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const real = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const copies = path.join(yield* real.realPath(home), 'copies')
          const out = path.join(copies, 'next')
          yield* real.makeDirectory(copies)
          const names = Effect.map(real.readDirectory(dataDir), found => found.toSorted())
          const before = yield* names
          const spy: FileSystem.FileSystem = {
            ...real,
            makeDirectory: (folder, options) =>
              folder === out
                ? real.makeDirectory(folder, options).pipe(Effect.andThen(real.remove(folder)), Effect.andThen(real.symlink(dataDir, folder)))
                : real.makeDirectory(folder, options),
          }

          // Guard proved: the live folder never becomes "the folder this backup made", so nothing in it is written or removed.
          const said = yield* linesOf(
            takeCopy(['--database', sqlite, '--out', out, '--way', 'stream', '--min-free-gb', '0']).pipe(Effect.provideService(FileSystem.FileSystem, spy)),
          )
          assert.include(said, '"reason":"folder-swapped"')
          assert.deepStrictEqual(yield* names, before)
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'a log that began anew while it was read is read again into the same file, and nothing is removed by its name',
    () =>
      Effect.gen(function* () {
        const real = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* real.makeTempDirectoryScoped({ prefix: 'notrecode-backup-log-' })
        const database = path.join(root, 'live.sqlite')
        const wal = `${database}-wal`
        const out = path.join(root, 'copy')
        yield* real.makeDirectory(out)
        yield* real.writeFileString(database, 'the database')
        yield* real.writeFile(`${database}-shm`, logIndex(2))
        const first = new Uint8Array(4_000).fill(1)
        // Shorter than the first one: what is left of the first reading must be cut off.
        const second = new Uint8Array(1_000).fill(2)
        yield* real.writeFile(wal, first)
        const removed: Array<string> = []
        let readings = 0
        const spy: FileSystem.FileSystem = {
          ...real,
          remove: (file, options) =>
            Effect.andThen(
              Effect.sync(() => removed.push(file)),
              real.remove(file, options),
            ),
          stream: (file, options) => {
            if (file !== wal) return real.stream(file, options)
            readings++

            return readings === 1 ? Stream.ensuring(real.stream(file, options), Effect.orDie(real.writeFile(wal, second))) : real.stream(file, options)
          },
        }

        const said = yield* linesOf(
          Effect.gen(function* () {
            const identity = yield* identityOf(out)
            yield* copyBytes(['--database', database, '--wal', wal, '--out-dir', out, '--out-identity', identity, '--way', 'stream'])
          }).pipe(Effect.provideService(FileSystem.FileSystem, spy)),
        )
        assert.include(said, '"event":"copy-done"')
        assert.strictEqual(readings, 2)
        assert.deepStrictEqual(yield* real.readFile(path.join(out, 'live.sqlite-wal')), second)
        // Guard proved: a name could lead to the live log by then, so the copier removes none.
        assert.deepStrictEqual(removed, [])
      }).pipe(Effect.scoped, Effect.provide(platform)),
    30_000,
  )

  it.effect('on a disk that does not number its folders, a link in the place of a folder is another folder', () =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* real.makeTempDirectoryScoped({ prefix: 'notrecode-backup-identity-' })
      const folder = path.join(root, 'folder')
      const other = path.join(root, 'other')
      yield* real.makeDirectory(folder)
      yield* real.makeDirectory(other)
      const spy: FileSystem.FileSystem = { ...real, stat: file => Effect.map(real.stat(file), info => ({ ...info, ino: Option.none() })) }
      const identity = identityOf(folder).pipe(Effect.provideService(FileSystem.FileSystem, spy))
      const before = yield* identity
      assert.strictEqual(yield* identity, before)
      yield* real.remove(folder)
      yield* real.symlink(other, folder)
      assert.notStrictEqual(yield* identity, before)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect(
    "a person's backup into the folder of the daily ones is refused, and nothing is written there",
    () =>
      withHome(({ home, dataDir, sqlite, gate }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* TestClock.setTime(now)
          yield* fs.makeDirectory(gate, { recursive: true })
          // Guard proved: archives in this folder are removed by age, so one a person asked for may not lie there.
          const failure = yield* InstallationBackup.backup({
            home,
            dataDir,
            sqlite,
            input: { out: path.join(gate, 'notrecode-20261130T000000Z.tar.gz') },
          }).pipe(Effect.flip)
          assert.include(failure.message, 'keeps its own daily backups')
          assert.deepStrictEqual(yield* fs.readDirectory(gate), [])
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )

  it.effect(
    'an attempt that failed while nobody waited tells the next ask its own reason; one that met a running backup earns no wait',
    () =>
      withHome(({ home, dataDir, sqlite, gate, record }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          yield* TestClock.setTime(now)
          yield* fs.makeDirectory(gate, { recursive: true })
          const ask = InstallationBackup.recent({
            home,
            dataDir,
            sqlite,
            maxAgeMillis: 24 * hour,
            alive: () => Effect.succeed(false),
            freeBytes: () => Effect.succeed(10_000_000_000),
          })
          const ended = (reason: string) =>
            Gate.writeAttempt(record, attemptAt({ phase: 'failed', pid: 4242, startedAt: now, message: `it said ${reason}`, hint: 'Do this.', reason }))

          yield* ended('another-backup-running')
          // Guard proved: the reason is the attempt's own, not "was cut".
          assert.strictEqual((yield* Effect.flip(ask)).message, 'it said another-backup-running')
          assert.isUndefined((yield* Gate.readState(record))?.cut, 'waiting behind another backup is no cut')

          yield* ended('check-failed')
          assert.strictEqual((yield* Effect.flip(ask)).message, 'it said check-failed')
          assert.strictEqual((yield* Gate.readState(record))?.cut?.attempts, 1, 'a real failure is one')
        }),
      ).pipe(Effect.provide(platform)),
    30_000,
  )
})
