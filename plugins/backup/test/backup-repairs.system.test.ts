import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Path, Queue, Sink, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { Child } from '../src/child-command.ts'
import { InstallationBackup } from '../src/backup.ts'
import { FreeSpace } from '../src/copy-child.ts'
import { takeCopy } from '../src/copy-take.ts'
import { databaseCopy } from '../src/database-copy.ts'
import { platform } from './harness.ts'

/**
 * The repairs that need real processes: the check of an archive in its own child, and the database copy taken by its
 * own child with a live writer, a swapped folder and a left-behind copy, plus the free-space look taken in process.
 * The cases that need no child are in `backup-repairs.test.ts`.
 */

/** Rows the live database starts with. */
const seeded = 300

const GB = 1024 * 1024 * 1024

interface Live {
  readonly home: string
  readonly dataDir: string
  readonly sqlite: string
  readonly root: string
}

/** A home with a live database of `seeded` rows, open in WAL mode while `use` runs, as a server keeps it. */
const withLive = <A, E, R>(use: (live: Live) => Effect.Effect<A, E, R | SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backup-repairs-system-' })
    const home = path.join(root, 'home')
    const dataDir = path.join(home, 'data')
    const sqlite = path.join(dataDir, 'notrecode.sqlite')
    yield* fs.makeDirectory(dataDir, { recursive: true })

    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE rows_t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`
      yield* Effect.forEach(
        Array.from({ length: seeded }, (_, index) => index + 1),
        id => sql`INSERT INTO rows_t (id, v) VALUES (${id}, ${`row ${id}`})`,
        { discard: true },
      )

      return yield* use({ home, dataDir, sqlite, root })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
  }).pipe(Effect.scoped, Effect.provide(platform))

/** One line a database copy child writes: a JSON object. */
interface Event {
  readonly event: string
  readonly at?: string
  readonly reason?: string
  readonly message?: string
  readonly detail?: string
  readonly hint?: string
  readonly database?: string
}

/** A copy child started in `take` mode, its stdout read line by line into a queue, its stdin open for `go`. */
const spawnTake = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* Child.of({ entry: Child.copy, execPath: process.execPath, script: undefined })
    if (child === undefined) return yield* Effect.die('this test build has no database copy command to start')
    const handle = yield* spawner.spawn(
      ChildProcess.make(child.execPath, ['--no-warnings', ...child.args, 'take', ...args], {
        stdin: { stream: 'pipe', endOnDone: false },
        stdout: 'pipe',
        stderr: 'inherit',
        killSignal: 'SIGKILL',
      }),
    )
    const lines = yield* Queue.unbounded<string>()
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => Queue.offer(lines, line)),
      Effect.forkScoped,
    )

    return { handle, lines }
  })

const isEvent = (value: unknown): value is Event => typeof value === 'object' && value !== null && 'event' in value && typeof value.event === 'string'

const parseEvent = (line: string): Event | undefined => {
  try {
    const value: unknown = JSON.parse(line)

    return isEvent(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** The next event that `wanted` accepts; lines that are not events are skipped. */
const nextEvent = (lines: Queue.Queue<string>, wanted: (event: Event) => boolean): Effect.Effect<Event> =>
  Effect.suspend(() =>
    Queue.take(lines).pipe(
      Effect.flatMap(line => {
        const event = parseEvent(line)
        if (event !== undefined && wanted(event)) return Effect.succeed(event)

        return nextEvent(lines, wanted)
      }),
    ),
  )

/** Lets a paused copy go on: one line on its stdin. */
const go = (handle: ChildProcessSpawner.ChildProcessHandle) => Stream.run(Stream.make(new TextEncoder().encode('go\n')), handle.stdin)

/** The salt of a log: bytes 16 to 24 of its header. It changes when the log restarts. */
const saltOf = (fs: FileSystem.FileSystem, wal: string) => Effect.map(fs.readFile(wal), bytes => Array.from(bytes.slice(16, 24)).join(','))

/** The rows of the copy a take reported, read on its own connection; the live one is not used for it. */
const countOf = (database: string) =>
  Effect.gen(function* () {
    const copied = yield* SqlClient.SqlClient
    const [row] = yield* copied<{ readonly n: number; readonly top: number }>`SELECT COUNT(*) AS n, MAX(id) AS top FROM rows_t`

    return row
  }).pipe(Effect.provide(SqlitePlatform.node({ filename: database, readonly: true })))

describe('the repairs of the backup, in real processes', () => {
  it.live(
    'the archive check in its own child: one byte of the snapshot changed after its check is refused, and no archive takes the name',
    () =>
      withLive(({ home, dataDir, sqlite }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const backups = path.join(home, 'backups')
          yield* fs.makeDirectory(backups, { recursive: true })
          const out = path.join(backups, 'notrecode-20261201T000000Z.tar.gz')

          // Guard proved: the check of the archive, read in its child, refuses an archive whose snapshot changed after its check.
          // No limit is given, so the copier gets the zero limit `backup` passes.
          const failure = yield* InstallationBackup.backup({
            home,
            dataDir,
            sqlite,
            input: { out },
            starter: { service: spawner, execPath: process.execPath, script: undefined, platform: process.platform },
            checkInChild: true,
            measure: snapshot =>
              Effect.gen(function* () {
                const bytes = yield* fs.readFile(snapshot)
                const last = bytes.length - 1
                bytes[last] = (bytes[last] ?? 0) ^ 0xff
                yield* fs.writeFile(snapshot, bytes)
              }).pipe(Effect.orDie),
          }).pipe(Effect.flip)

          assert.strictEqual(failure._tag, 'ArchiveInvalid', `it said ${failure._tag}: ${failure.message}`)
          assert.include(failure.message, 'full check', 'the child names the check that failed')
          assert.isFalse(yield* fs.exists(out), 'no archive took the name')
          assert.isFalse(yield* fs.exists(`${out}.verified.json`), 'no record names it verified')
        }),
      ),
    120_000,
  )

  it.live(
    'a folder swapped during the copy is refused as folder-swapped: no new file appears in the decoy folder, and its old bytes stay',
    () =>
      withLive(({ sqlite, root }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const copies = path.join(root, 'copies')
          const out = path.join(copies, 'next')
          const moved = path.join(copies, 'moved-away')
          const decoy = path.join(root, 'decoy')
          yield* fs.makeDirectory(copies, { recursive: true })
          const { handle, lines } = yield* spawnTake(['--database', sqlite, '--out', out, '--way', 'stream', '--pause-at', 'before-wal'])
          yield* nextEvent(lines, event => event.event === 'pause' && event.at === 'before-wal')
          yield* fs.rename(out, moved)
          yield* fs.makeDirectory(decoy, { recursive: true })
          yield* fs.writeFileString(path.join(decoy, 'notrecode.sqlite'), 'a decoy database')
          yield* fs.writeFileString(path.join(decoy, 'copy.json'), '{"state":"copying"}')
          yield* fs.symlink(decoy, out)
          const before = yield* fs.readDirectory(decoy).pipe(Effect.map(names => names.toSorted()))
          const decoyBytes = yield* fs.readFileString(path.join(decoy, 'notrecode.sqlite'))

          // Guard proved: the copy asks, before each file, whether the folder is still its own, and stops when it is not.
          yield* go(handle)
          const failed = yield* nextEvent(lines, event => event.event === 'failed' || event.event === 'result')
          assert.strictEqual(failed.event, 'failed', `it said ${failed.event}`)
          assert.strictEqual(failed.reason, 'folder-swapped')
          assert.strictEqual(yield* fs.readFileString(path.join(decoy, 'notrecode.sqlite')), decoyBytes, 'the decoy database is byte for byte as it was')
          assert.deepStrictEqual(
            yield* fs.readDirectory(decoy).pipe(Effect.map(names => names.toSorted())),
            before,
            'the copy wrote no file into the decoy folder',
          )
        }),
      ),
    120_000,
  )

  it.live(
    'a log restarted while the copy reads it in stream mode: the copy verifies and holds the rows of one moment',
    () =>
      withLive(({ sqlite, root }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const sql = yield* SqlClient.SqlClient
          const wal = `${sqlite}-wal`
          const copies = path.join(root, 'copies-restart')
          const out = path.join(copies, 'next')
          yield* fs.makeDirectory(copies, { recursive: true })
          // A passive checkpoint moves every frame into the database and keeps the log, so the copy starts from a full log.
          const [moved] = yield* sql<{ readonly busy: number; readonly log: number; readonly checkpointed: number }>`PRAGMA wal_checkpoint(PASSIVE)`
          assert.strictEqual(moved?.busy, 0, 'no reader blocked the checkpoint')
          assert.strictEqual(moved?.log, moved?.checkpointed, 'every frame was moved; the log is not emptied')
          const { handle, lines } = yield* spawnTake(['--database', sqlite, '--out', out, '--way', 'stream', '--pause-at', 'wal-half'])
          yield* nextEvent(lines, event => event.event === 'pause' && event.at === 'wal-half')
          // The writer commits while the copy is paused until the log restarts: its salt changes. That is the signal waited on.
          const before = yield* saltOf(fs, wal)
          let salt = before
          let commits = 0
          // Then as many commits as the old log had frames: the new log reaches the half that is still to be read.
          const wanted = moved?.log ?? 0
          assert.isAbove(wanted, 0)
          for (let id = seeded + 1; salt === before ? commits < 200 : commits < wanted; id++) {
            yield* sql`INSERT INTO rows_t (id, v) VALUES (${id}, ${`row ${id}`})`
            commits++
            salt = yield* saltOf(fs, wal)
          }
          assert.notStrictEqual(salt, before, `the log restarted within ${commits} commits`)
          yield* go(handle)
          const result = yield* nextEvent(lines, event => event.event === 'result' || event.event === 'failed')
          assert.strictEqual(result.event, 'result', `the copy verifies; it said ${result.reason ?? 'nothing'}: ${result.detail ?? ''}`)
          const counted = yield* countOf(result.database ?? '')
          assert.strictEqual(counted?.n, counted?.top, 'the rows of the copy are one contiguous run: no commit is half in it')
          assert.isAtLeast(counted?.n ?? 0, seeded)
          assert.isAtMost(counted?.n ?? 0, seeded + commits)
          // Ending stdin lets the copy be removed, as the take does after a verified copy.
          yield* Stream.run(Stream.empty, handle.stdin)
        }),
      ),
    120_000,
  )

  it.live(
    'a log emptied by a truncating checkpoint, with no pause: the copy verifies and holds all rows',
    () =>
      withLive(({ sqlite, root }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const sql = yield* SqlClient.SqlClient
          const copies = path.join(root, 'copies-empty')
          const out = path.join(copies, 'next')
          yield* fs.makeDirectory(copies, { recursive: true })
          yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`
          // Guard proved: an empty log is a valid log: the copy is verified with every row and no frame is lost.
          const { handle, lines } = yield* spawnTake(['--database', sqlite, '--out', out, '--way', 'stream'])
          const result = yield* nextEvent(lines, event => event.event === 'result' || event.event === 'failed')
          assert.strictEqual(result.event, 'result', `the copy verifies; it said ${result.reason ?? 'nothing'}: ${result.detail ?? ''}`)
          const counted = yield* countOf(result.database ?? '')
          assert.strictEqual(counted?.n, seeded)
          assert.strictEqual(counted?.top, seeded)
          yield* Stream.run(Stream.empty, handle.stdin)
        }),
      ),
    120_000,
  )

  it.live(
    'a copy that fails its check stays, and the first run says so itself: unverified-copy-waiting, naming the folder and the check that failed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-backup-repairs-damaged-' })
        const sqlite = path.join(root, 'data', 'notrecode.sqlite')
        yield* fs.makeDirectory(path.dirname(sqlite), { recursive: true })
        // A database whose index page is damaged after it is written: it opens, and quick_check fails on it.
        // The index is partial, so counting the rows never reads it: only the check meets the damage.
        // The server keeps it open the whole time, so its log stays beside it with frames, as a live server's does.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql`CREATE TABLE rows_t (id INTEGER PRIMARY KEY, v TEXT NOT NULL)`
          yield* sql`CREATE INDEX rows_v ON rows_t (v) WHERE id > 0`
          yield* Effect.forEach(
            Array.from({ length: seeded }, (_, index) => index + 1),
            id => sql`INSERT INTO rows_t (id, v) VALUES (${id}, ${`row ${id}`})`,
            { discard: true },
          )
          yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`
          const [rootRow] = yield* sql<{ readonly rootpage: number }>`SELECT rootpage FROM sqlite_schema WHERE type = 'index' AND name = 'rows_v'`
          const [size] = yield* sql<{ readonly page_size: number }>`PRAGMA page_size`
          const damaged = { page: rootRow?.rootpage ?? 0, pageSize: size?.page_size ?? 0 }
          const bytes = yield* fs.readFile(sqlite)
          bytes.fill(0xff, (damaged.page - 1) * damaged.pageSize, damaged.page * damaged.pageSize)
          yield* fs.writeFile(sqlite, bytes)
          // Frames after the damage: the log is live and holds them, the index page is not rewritten.
          yield* sql`CREATE TABLE marker (id INTEGER PRIMARY KEY)`
          yield* sql`INSERT INTO marker (id) VALUES (1)`

          // Guard proved: the caller hears about a copy left behind at once, not only at the next backup.
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const left = path.join(root, 'backups', 'copies', 'first')
          const failure = yield* databaseCopy({
            home: root,
            sqlite,
            databaseBytes: bytes.length,
            name: 'first',
            starter: { service: spawner, execPath: process.execPath, script: undefined, platform: 'linux' },
            minFreeBytes: 0,
            reserveBytes: 0,
          }).pipe(Effect.scoped, Effect.flip)
          assert.strictEqual(failure.reason, 'unverified-copy-waiting', failure.message)
          assert.include(failure.message, 'check-failed', 'it names the check that failed')
          assert.include(failure.message, `The copy stays in ${left}`, 'it names the folder')
          assert.include(yield* fs.readFileString(path.join(left, 'copy.json')), 'not verified')
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: sqlite })))
      }).pipe(Effect.scoped, Effect.provide(platform)),
    120_000,
  )

  it.live(
    'free space that falls under the limit before the log is moved: low-space, and the out folder and its copy are gone',
    () =>
      withLive(({ sqlite, root }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const copies = path.join(root, 'copies-space')
          const out = path.join(copies, 'next')
          yield* fs.makeDirectory(copies, { recursive: true })
          // The disk answers from its state: plenty while the folder does not exist yet, and exactly the limit once it does.
          // The watch fails only below the limit; the look before the fold needs room for the log as well, and there is none.
          const freeOf = (_directory: string) => Effect.orDie(Effect.map(fs.exists(out), exists => (exists ? GB : 2 ** 50)))
          const lines = yield* Queue.unbounded<string>()
          const stdio = Stdio.layerTest({
            args: Effect.succeed([]),
            stdin: Stream.never,
            stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(lines, String(chunk))),
          })
          yield* takeCopy(['--database', sqlite, '--out', out, '--way', 'stream', '--min-free-gb', '1']).pipe(
            Effect.provideService(FreeSpace, freeOf),
            Effect.provide(stdio),
          )
          const failed = yield* nextEvent(lines, event => event.event === 'failed' || event.event === 'result')
          assert.strictEqual(failed.event, 'failed', 'the take stops on the low disk')
          assert.strictEqual(failed.reason, 'low-space')
          assert.include(failed.detail ?? '', 'too few to move the log into the copy')
          assert.isFalse(yield* fs.exists(out), 'the out folder and its copy are gone')
        }),
      ),
    120_000,
  )

  it.live(
    'a folder left with only its record does not stop the next copy; one that also holds a copy does',
    () =>
      withLive(({ sqlite, root }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const copies = path.join(yield* fs.realPath(root), 'copies-record')
          const left = path.join(copies, 'left')
          const record = path.join(left, 'copy.json')
          const leave = Effect.andThen(
            fs.makeDirectory(left, { recursive: true }),
            fs.writeFileString(record, JSON.stringify({ kind: 'working copy', state: 'not verified', database: sqlite })),
          )
          const ends = (name: string) =>
            Effect.scoped(
              Effect.gen(function* () {
                const { handle, lines } = yield* spawnTake(['--database', sqlite, '--out', path.join(copies, name), '--way', 'stream', '--min-free-gb', '0'])
                const said = yield* nextEvent(lines, event => event.event === 'result' || event.event === 'failed')
                yield* Stream.run(Stream.empty, handle.stdin)

                return said
              }),
            )

          yield* leave
          // Guard proved: nothing is lost with a record that stands alone, so it blocks nobody.
          const first = yield* ends('first')
          assert.strictEqual(first.event, 'result', `it said ${first.reason ?? 'nothing'}: ${first.detail ?? ''}`)
          assert.isFalse(yield* fs.exists(left), 'the empty leftover is gone')

          yield* leave
          yield* fs.writeFileString(path.join(left, path.basename(sqlite)), 'a copy that did not pass')
          assert.strictEqual((yield* ends('second')).reason, 'unverified-copy-waiting')
          assert.isTrue(yield* fs.exists(record))
        }),
      ),
    120_000,
  )
})
