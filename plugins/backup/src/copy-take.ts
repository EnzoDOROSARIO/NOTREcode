import { Host } from '@notrecode/host/host'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { type Cause, Context, DateTime, Deferred, Effect, FileSystem, Layer, Option, Path, Queue, Schedule, type Schema, type Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { Child } from './child-command.ts'
import { emit, endFailed, type Event, freeBytes, option, parse, stdinLines } from './copy-child.ts'
import { CopyFailed, failed, folderSwapped } from './copy-errors.ts'
import { identityOf, stillThere } from './copy-folder.ts'
import { foldAndVerify, type LogMark } from './copy-verify.ts'

/**
 * One working copy of a live SQLite database in WAL mode, checked, in a new folder, for as long as the caller reads it.
 *
 * `--database <file> --out <folder that does not exist> [--way clone|stream] [--quick] [--min-free-gb 3]
 *  [--max-log-gb 2] [--max-hold-seconds 60] [--reserve-bytes 0] [--pause-at …]`
 *
 * The end of stdin says that the caller is done, or dead. During the copy it stops the copy. Once the copy is complete it
 * stops nothing: the check goes on to its end, so a caller that died leaves no copy without an answer. A verified copy is
 * removed when stdin has ended, by name; a copy that did not pass stays for a person.
 *
 * The live side is read only: one process holds a read (`copy-hold.ts`), one copies the bytes (`copy-bytes.ts`), and this one looks
 * at names and sizes. Nothing beside the live database is written, renamed, truncated, checkpointed or removed, and the
 * new folder may not be in the live database's own folder.
 *
 * The copy is complete once the reader says it held to the end. Before that, a failure removes the files this run made,
 * by name; so does a disk too full to move the log into the copy, looked at right before that. After that, nothing is
 * thrown away: a copy that does not pass stays, and `copy.json` says "not verified".
 * The record says so from before the first byte, so when this process itself is killed the folder stays as "not
 * verified" too. Only "verified" ever counts as a backup, and while a folder that is not verified lies beside the new
 * one, no new copy is made: a person decides about it.
 * The folder and its files are for their owner alone (0700, 0600) from the moment they are made.
 * Every wait on the live side ends: the reader or the copier dies, the disk or the log passes its limit, or time is up.
 */
const GB = 1024 ** 3
const RECORD = 'copy.json'
/** Marks a folder this file made for a caller. Only such a folder may be removed once its copy is verified. */
const KIND = 'working copy'
const OWNER_ONLY_FOLDER = 0o700
const OWNER_ONLY_FILE = 0o600
const text = (value: Schema.Json | undefined) => (typeof value === 'string' ? value : JSON.stringify(value))

interface Role {
  readonly name: 'reader' | 'copier'
  readonly handle: ChildProcessSpawner.ChildProcessHandle
  /** Its lines, in order. The queue ends with the process's stdout, so nobody waits for a dead process. */
  readonly events: Queue.Queue<Event, Cause.Done>
}

/** Starts one of the two processes. It is killed, and its end awaited, when the surrounding scope closes. */
const start = Effect.fn('database copy child')(function* (name: Role['name'], role: 'hold' | 'copy', args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const child = yield* Child.of({ entry: Child.copy, execPath: host.execPath, script: host.script })
  if (child === undefined) return yield* failed('no-child', 'this build has no file to start the reader and the copier from', 'Install NOTREcode again.')
  const handle = yield* spawner.spawn(
    ChildProcess.make(child.execPath, ['--no-warnings', ...child.args, role, ...args], {
      stdin: { stream: 'pipe', endOnDone: false },
      stdout: 'pipe',
      stderr: 'inherit',
      killSignal: 'SIGKILL',
    }),
  )
  const events = yield* Queue.unbounded<Event, Cause.Done>()
  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line => Queue.offer(events, parse(line))),
    Effect.ensuring(Queue.end(events)),
    Effect.forkScoped,
  )

  return { name, handle, events } satisfies Role
})

const ended = {
  reader: (detail: string) => failed('reader-ended', detail, 'The live server is unharmed. Start the backup again.'),
  copier: (detail: string) => failed('copy-failed', detail, 'Repair what it names (often a full disk), then start the backup again.'),
}

/** The next event with this name. Lines before it are passed on, so a caller sees the pauses and sizes. */
const next = (role: Role, name: string): Effect.Effect<Event, CopyFailed, Stdio.Stdio> =>
  Queue.take(role.events).pipe(
    Effect.mapError(() => ended[role.name](`the ${role.name} ended before it said "${name}"`)),
    Effect.flatMap(event => {
      if (event.event === 'failed')
        // A child that knows its cause says all three. The caller needs the name: after `clone-refused` it copies in full.
        return Effect.fail(
          typeof event.reason === 'string' && typeof event.hint === 'string'
            ? failed(event.reason, text(event.detail), event.hint)
            : ended[role.name](text(event.detail)),
        )
      return Effect.andThen(Effect.orDie(emit(event)), event.event === name ? Effect.succeed(event) : next(role, name))
    }),
  )

const say = (role: Role, line: string) =>
  Stream.run(Stream.make(new TextEncoder().encode(`${line}\n`)), role.handle.stdin).pipe(
    Effect.mapError(error => ended[role.name](`it takes no input: ${error.message}`)),
  )

const above = (args: ReadonlyArray<string>, name: string, fallback: number) => {
  const value = Number(option(args, name) ?? fallback)
  return Number.isFinite(value) && value > 0
    ? Effect.succeed(value)
    : Effect.fail(failed('bad-option', `--${name} needs a number above 0`, `Leave --${name} out to use ${fallback}.`))
}

/** 0 is an answer here: a caller that named no limit keeps no space free. The product always names one. */
const zeroOrMore = (args: ReadonlyArray<string>, name: string, fallback: number) => {
  const value = Number(option(args, name) ?? fallback)
  return Number.isFinite(value) && value >= 0
    ? Effect.succeed(value)
    : Effect.fail(failed('bad-option', `--${name} needs a number of 0 or more`, `Leave --${name} out to use ${fallback}.`))
}

/** SQLite itself is the lock: the system frees it when this process dies, so a dead backup never blocks the next one. */
const onlyBackupIn = (folder: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const lock = path.join(folder, 'copy.lock')
    // SQLite makes a new file readable by others, so the file is made first, for its owner only.
    yield* Effect.scoped(fs.open(lock, { flag: 'a', mode: OWNER_ONLY_FILE }))
    const context = yield* Layer.build(SqlitePlatform.plain({ filename: lock, readonly: false, busyTimeout: 0 }))
    yield* Context.get(context, SqlClient.SqlClient).unsafe('BEGIN EXCLUSIVE')
  }).pipe(
    Effect.mapError(error =>
      error.reason._tag === 'LockTimeoutError'
        ? failed('another-backup-running', `another backup into ${folder} is running`, 'Wait until it ends, then start this one again.')
        : failed('lock-unusable', String(error.reason), `Check that ${folder} can be written.`),
    ),
  )

/** The folders in `parent` whose record does not say "verified". A record that cannot be read counts as not verified. */
const notVerifiedIn = (parent: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folders = (yield* fs.readDirectory(parent)).map(name => path.join(parent, name))

    return yield* Effect.filter(folders, folder =>
      Effect.gen(function* () {
        // Files lie here too, like the lock: only a folder can hold a copy.
        const isFolder = yield* fs.stat(folder).pipe(
          Effect.map(info => info.type === 'Directory'),
          Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed(false)),
        )
        const file = path.join(folder, RECORD)
        if (!isFolder || !(yield* fs.exists(file))) return false

        return parse(yield* Effect.orElseSucceed(fs.readFileString(file), () => '')).state !== 'verified'
      }),
    )
  }).pipe(
    Effect.mapError(error => failed('backups-unreadable', `${parent}: ${error.message}`, 'Make the backup folder readable, then start the backup again.')),
  )

/** The files a run can make in `folder` for the database of this name. Removal goes through these names and nothing else. */
const filesOf = (path: Path.Path, folder: string, database: string) => {
  const copy = path.join(folder, path.basename(database))

  return { copy, copies: [copy, `${copy}-wal`, `${copy}-shm`], records: [path.join(folder, `${RECORD}.new`), path.join(folder, RECORD)] }
}

/** Removes a verified working copy: the copy first, its record last, then the folder if nothing else is in it. */
const removeCopy = (folder: string, identity: string, database: string) =>
  Effect.gen(function* () {
    if (!(yield* stillThere(folder, identity))) return
    const fs = yield* FileSystem.FileSystem
    const files = filesOf(yield* Path.Path, folder, database)
    yield* Effect.forEach([...files.copies, ...files.records], file => fs.remove(file, { force: true }), { discard: true })
    // Not recursive: a folder that still holds a file nobody here made refuses, and stays.
    yield* fs.remove(folder)
  }).pipe(Effect.ignore)

/**
 * Removes what a run left that was killed after its copy had passed, or after a failed one was already removed and only
 * its record was left. Asked under the lock, so no caller reads it any more. Only a real folder (never a link) with this
 * file's mark; a copy only with the word "verified". Anything else is not ours to remove.
 */
const clearFinished = (parent: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const name of yield* fs.readDirectory(parent)) {
      const folder = path.join(parent, name)
      const identity = yield* Effect.orElseSucceed(identityOf(folder), () => '')
      if ((yield* Effect.orElseSucceed(fs.realPath(folder), () => '')) !== folder) continue
      const record = parse(yield* Effect.orElseSucceed(fs.readFileString(path.join(folder, RECORD)), () => ''))
      if (record.kind !== KIND || typeof record.database !== 'string') continue
      const onlyRecord = (yield* fs.readDirectory(folder)).every(file => file === RECORD || file === `${RECORD}.new`)
      if (record.state === 'verified' || onlyRecord) yield* removeCopy(folder, identity, record.database)
    }
  }).pipe(Effect.ignore)

const take = Effect.fn('database copy take')(function* (args: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const databaseOption = option(args, 'database')
  const outOption = option(args, 'out')
  const way = option(args, 'way')
  const pauseAt = option(args, 'pause-at')
  const quick = args.includes('--quick')
  if (databaseOption === undefined || outOption === undefined || (way !== 'stream' && way !== 'clone'))
    return yield* failed('bad-option', '--database, --out and --way stream|clone', 'Pass the database file and a folder that does not exist yet.')
  const minFree = (yield* zeroOrMore(args, 'min-free-gb', 3)) * GB
  const maxLog = (yield* above(args, 'max-log-gb', 2)) * GB
  const maxHoldSeconds = yield* above(args, 'max-hold-seconds', 60)
  /** What the caller will write beside the copy, for example its archive. Asked for at the start only. */
  const reserve = yield* zeroOrMore(args, 'reserve-bytes', 0)

  const gone = yield* Deferred.make<void>()
  const words = yield* Queue.unbounded<string>()
  yield* (yield* stdinLines).pipe(
    Stream.runForEach(line => Queue.offer(words, line)),
    Effect.ignore,
    Effect.ensuring(Deferred.succeed(gone, undefined)),
    Effect.forkScoped,
  )

  // Real paths, so no link can make the two sides the same place.
  const database = yield* fs
    .realPath(databaseOption)
    .pipe(Effect.mapError(() => failed('no-database', `there is no database at ${databaseOption}`, 'Pass the file you mean to back up.')))
  const wanted = path.resolve(outOption)
  const parent = yield* fs
    .realPath(path.dirname(wanted))
    .pipe(Effect.mapError(() => failed('no-backup-folder', `${path.dirname(wanted)} does not exist`, 'Create it first.')))
  const out = path.join(parent, path.basename(wanted))
  const [backupSide, liveSide] = yield* Effect.all([fs.stat(parent), fs.stat(path.dirname(database))])
  // The folder itself is compared too: on a disk that ignores case, one folder has several spellings.
  const sameFolder =
    parent === path.dirname(database) ||
    (backupSide.dev === liveSide.dev && Option.isSome(liveSide.ino) && Option.getOrNull(backupSide.ino) === liveSide.ino.value)
  if (sameFolder)
    return yield* failed('out-beside-database', `${out} would be in the folder of the live database`, 'Pass a folder below a backup folder of its own.')
  for (const beside of [`${database}-wal`, `${database}-shm`])
    if (!(yield* fs.exists(beside)))
      return yield* failed(
        'no-live-log',
        `${beside} is missing: no server has this database open in WAL mode`,
        'Start the server that owns the database, then try again.',
      )

  yield* onlyBackupIn(parent)
  yield* clearFinished(parent)
  // Asked after the lock: the folder of a backup that still runs says "not verified" as well.
  const waiting = yield* notVerifiedIn(parent)
  if (waiting.length > 0)
    return yield* failed(
      'unverified-copy-waiting',
      `no new copy was made, because this one is not verified: ${waiting.join(', ')}`,
      'Look at that copy, then move its folder away or delete it, and start the backup again. The verified backups are untouched.',
    )

  const sizeOf = (file: string) => Effect.map(fs.stat(file), info => Number(info.size))
  const sizes = Effect.all({ database: sizeOf(database), log: sizeOf(`${database}-wal`) })
  const atStart = yield* sizes
  const freeAtStart = yield* freeBytes(parent)
  // A clone takes nothing at first, but moving the log into it writes up to the log's size.
  const needed = minFree + reserve + (way === 'stream' ? atStart.database + 2 * atStart.log : atStart.log)
  if (freeAtStart < needed)
    return yield* failed('low-space', `${freeAtStart} bytes are free, ${needed} are needed`, 'Free space on this disk, then start the backup again.')
  const seen = { freeLowest: freeAtStart, logHighest: atStart.log }
  let freeBeforeCheck: number | null = null

  const made = filesOf(path, out, database)
  const { copy } = made
  const startedAt = DateTime.formatIso(yield* DateTime.now)
  /** For the record only: a reading that fails says "unknown" and ends nothing. */
  const look = freeBytes(parent).pipe(
    Effect.tap(free =>
      Effect.sync(() => {
        seen.freeLowest = Math.min(seen.freeLowest, free)
      }),
    ),
    Effect.orElseSucceed(() => null),
  )

  const watch = Effect.gen(function* () {
    const free = yield* freeBytes(parent)
    const { log } = yield* sizes
    seen.freeLowest = Math.min(seen.freeLowest, free)
    seen.logHighest = Math.max(seen.logHighest, log)
    if (free < minFree)
      return yield* failed('low-space', `free space fell to ${free} bytes during the copy`, 'Free space on this disk, then start the backup again.')
    if (log > maxLog)
      return yield* failed(
        'log-too-big',
        `the live log grew to ${log} bytes; the limit is ${maxLog}`,
        'Restart the server that owns the database: that empties its log. Then start the backup again.',
      )
  }).pipe(Effect.repeat(Schedule.spaced('1 second')), Effect.andThen(Effect.never))

  const copyWhileHeld = Effect.scoped(
    Effect.gen(function* () {
      const reader = yield* start('reader', 'hold', ['--database', database])
      const ready = yield* next(reader, 'ready')
      const copier = yield* start('copier', 'copy', [
        '--database',
        database,
        '--wal',
        `${database}-wal`,
        '--out-dir',
        out,
        '--out-identity',
        identity,
        '--way',
        way,
        ...(pauseAt === undefined ? [] : ['--pause-at', pauseAt]),
      ])
      if (pauseAt !== undefined)
        yield* Queue.take(words).pipe(
          Effect.flatMap(line => say(copier, line)),
          Effect.forever,
          Effect.forkScoped,
        )
      const copying = Effect.gen(function* () {
        const mark = yield* next(copier, 'log-mark')
        const log = yield* next(copier, 'log-copied')
        yield* next(copier, 'copy-done')

        return { mark: { frames: Number(mark.frames), moved: Number(mark.moved), salt: text(mark.salt) } satisfies LogMark, copiedSalt: text(log.salt) }
      })
      // The reader says nothing until it is released, so any word or end of it during the copy is a failure.
      const readerLost = Effect.andThen(next(reader, 'held'), Effect.fail(ended.reader('the reader let go before the copy was done')))
      const callerGone = Effect.andThen(
        Deferred.await(gone),
        Effect.fail(failed('caller-gone', 'the process that asked for the copy ended', 'Start the backup again.')),
      )
      const copied = yield* Effect.raceAllFirst([copying, readerLost, watch, callerGone])
      yield* say(reader, 'release')
      // Its last word proves that it held the read until after the last byte.
      const held = yield* next(reader, 'held')

      return { ...copied, schemaVersion: Number(ready.schemaVersion), heldMs: Number(held.ms) }
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: maxHoldSeconds * 1000,
      orElse: () =>
        Effect.fail(
          failed('hold-too-long', `the copy was not done after ${maxHoldSeconds} s, so the read was let go`, 'Try again when the machine is less busy.'),
        ),
    }),
  )

  yield* fs
    .makeDirectory(out, { mode: OWNER_ONLY_FOLDER })
    .pipe(
      Effect.mapError(error => failed('folder-exists', `${out} could not be made as a new folder: ${error.message}`, 'Pass a folder that does not exist yet.')),
    )
  const identity = yield* identityOf(out).pipe(
    Effect.mapError(error =>
      failed('folder-unreadable', `${out}: ${error.message}`, 'Check the permissions of the backup folder, then start the backup again.'),
    ),
  )
  const swapped = folderSwapped(out)
  // A link put here since the line above that made the folder: what it leads to must not become "ours".
  if (identity === (yield* identityOf(path.dirname(database)))) return yield* swapped
  const record = (state: 'verified' | 'not verified', more: Event) =>
    Effect.gen(function* () {
      if (!(yield* stillThere(out, identity))) return yield* swapped
      const fresh = path.join(out, `${RECORD}.new`)
      yield* fs.writeFileString(fresh, `${JSON.stringify({ kind: KIND, state, startedAt, database, way, ...more }, null, 2)}\n`, { mode: OWNER_ONLY_FILE })
      yield* fs.rename(fresh, path.join(out, RECORD))
    })

  /** Asked right before the first write to the copy. A disk that is short must not keep a second database on it. */
  let refusedFold = false
  const roomForLog = Effect.gen(function* () {
    if (!(yield* stillThere(out, identity))) return yield* swapped
    const free = yield* freeBytes(parent)
    seen.freeLowest = Math.min(seen.freeLowest, free)
    const logBytes = yield* sizeOf(`${copy}-wal`)
    if (free < minFree + logBytes)
      return yield* failed(
        'low-space',
        `${free} bytes are free, too few to move the log into the copy`,
        'Free space on this disk, then start the backup again. The unfinished copy was removed.',
      )
  }).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        refusedFold = true
      }),
    ),
  )
  let left: ReadonlyArray<string> = [out]
  /** Removes what this run made, by name. Only while nobody can need the copy: it is not complete, or untouched since. */
  const removeOwn = Effect.gen(function* () {
    if (!(yield* stillThere(out, identity))) return
    const remove = (files: ReadonlyArray<string>) => Effect.forEach(files, file => Effect.ignore(fs.remove(file, { force: true })), { discard: true })
    yield* remove(made.copies)
    // The record goes last, and only when no copy is left: a copy must never lie here without "not verified".
    const copyLeft = yield* Effect.orElseSucceed(
      Effect.map(
        Effect.forEach(made.copies, file => fs.exists(file)),
        found => found.includes(true),
      ),
      () => true,
    )
    if (!copyLeft) yield* remove(made.records)
    const names = yield* Effect.orElseSucceed(fs.readDirectory(out), () => ['(unreadable)'])
    // Anything this run did not make stays, and so does the folder.
    if (names.length === 0) yield* Effect.ignore(fs.remove(out))
    left = (yield* Effect.orElseSucceed(fs.exists(out), () => true)) ? [out, ...names.map(name => path.join(out, name))] : []
  })
  const complete = yield* Effect.andThen(record('not verified', {}), copyWhileHeld).pipe(
    // The scope of the two processes is closed here, on success, failure and interruption: nobody writes any more.
    Effect.onExit(exit => (exit._tag === 'Success' ? Effect.void : removeOwn)),
    Effect.mapError(error => ({ error, left })),
  )

  const verified = yield* Effect.gen(function* () {
    // Too little space does not stop the check: it writes nothing, and passing it is what lets the copied log go.
    const beforeCheck = Effect.map(look, seenNow => {
      freeBeforeCheck = seenNow
    })
    const result = yield* foldAndVerify({
      copy,
      mark: complete.mark,
      copiedSalt: complete.copiedSalt,
      schemaVersion: complete.schemaVersion,
      quick,
      beforeFold: roomForLog,
      beforeCheck,
      beforeRemoval: Effect.flatMap(stillThere(out, identity), ours => (ours ? Effect.void : Effect.fail(swapped))),
    })
    const databaseBytes = yield* sizeOf(copy)
    yield* record('verified', {
      ...result,
      databaseBytes,
      heldMs: complete.heldMs,
      freeBeforeCheck,
      freeLowest: seen.freeLowest,
      lowSpaceSeen: seen.freeLowest < minFree,
      check: quick ? 'quick' : 'full',
    })

    // A backup that passed while space was short is good, but the person who reads the report must hear it.
    return { ...result, databaseBytes, freeBeforeCheck, lowSpaceSeen: seen.freeLowest < minFree }
  }).pipe(
    Effect.tapError(error =>
      refusedFold
        ? removeOwn
        : Effect.ignore(
            record('not verified', {
              freeLowest: seen.freeLowest,
              lowSpaceSeen: seen.freeLowest < minFree,
              problem: String('detail' in error ? `${error.reason}: ${error.detail}` : error),
            }),
          ),
    ),
    Effect.mapError(error => ({ error, left })),
  )

  yield* Effect.gen(function* () {
    const freeAtEnd = yield* Effect.orElseSucceed(freeBytes(parent), () => null)
    // A caller that died takes no answer: the copy is removed all the same.
    yield* Effect.ignore(
      emit({
        event: 'result',
        ok: true,
        way,
        database: copy,
        ...verified,
        heldMs: complete.heldMs,
        logBytesAtStart: atStart.log,
        logHighestBytes: seen.logHighest,
        freeAtStart,
        freeLowest: seen.freeLowest,
        freeAtEnd,
      }),
    )
    yield* Deferred.await(gone)
  }).pipe(Effect.ensuring(removeCopy(out, identity, database)))
})

const report = (error: unknown, left: ReadonlyArray<string>) => {
  const known = error instanceof CopyFailed ? error : failed('unexpected', String(error), 'Report this with the time it happened.')

  return endFailed({ reason: known.reason, detail: known.detail, hint: known.hint, left })
}

/** `take`: see the top of this file. It answers with one `result` or one `failed` line. */
export const takeCopy = (args: ReadonlyArray<string>) =>
  take(args).pipe(
    Effect.scoped,
    Effect.catch(error => ('left' in error ? report(error.error, error.left) : report(error, []))),
  )
