import { Effect, FileSystem, Option, Path, type PlatformError, Queue, Schedule, type Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { emit, endFailed, freeBytes, option, stdinLines } from './copy-child.ts'
import { CopyFailed, failed, folderSwapped } from './copy-errors.ts'
import { stillThere } from './copy-folder.ts'

/**
 * The copier: a process of its own that never opens SQLite. The database file goes first, its log second, the `-shm`
 * index never. Sources are opened for reading only; a target must not exist yet (`wx`), so it can overwrite nothing.
 *
 * - `stream` reads and writes 64 KiB at a time, and only the size the file had when it began.
 * - `clone` asks macOS for a clone (`clonefile`). Where that is refused it fails with `clone-refused`; it never falls back
 *   to a full copy by itself, because a full copy needs room its caller has not looked for. Node cannot make the clone:
 *   its `copyFile` answers ENOSYS to a forced one on macOS and writes every byte otherwise (Node 24, 2026-12-28).
 *
 * Before the first byte it reads the header of the `-shm` index and prints the log mark: how many frames the log had
 * and which log it was. The check of the copy needs it to know that no committed frame is missing.
 *
 * Every target is readable by its owner alone (0600), whatever rights the source has.
 *
 * It asks before each file whether the folder still is the one it was given (`--out-identity`): a link put in its place
 * could lead beside the live database.
 *
 * `copy --database <file> --wal <file>|none --out-dir <folder> --out-identity <what it is> --way stream|clone [--pause-at db-half,before-wal,wal-half]`
 * Each pause waits for one `go` line. The end of stdin means the parent died, and ends the copy.
 */
const CHUNK = 64 * 1024
const OWNER_ONLY = 0o600
/** SQLite's fixed layout: two equal 48-byte headers, then the count of frames already moved into the database. */
const INDEX_BYTES = 100
const INDEX_VERSION = 3007000

const CLONE = [
  'import ctypes, os, sys',
  "libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)",
  'libc.clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]',
  // A clone is born with the rights of its source. Its folder is closed to others already; the file follows at once.
  'if libc.clonefile(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0) != 0:',
  '    sys.exit("clonefile refused: " + os.strerror(ctypes.get_errno()))',
  `os.chmod(sys.argv[2], ${OWNER_ONLY})`,
].join('\n')

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const firstBytes = (file: string, length: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* (yield* FileSystem.FileSystem).open(file, { flag: 'r' })

      return Option.getOrElse(yield* handle.readAlloc(length), () => new Uint8Array(0))
    }),
  )

/** Bytes 16 to 24 of a log name it; an empty log has no name. */
const logName = (file: string) => Effect.map(firstBytes(file, 32), head => (head.length >= 32 ? hex(head.subarray(16, 24)) : ''))

const logMark = (database: string) =>
  Effect.gen(function* () {
    const bytes = yield* firstBytes(`${database}-shm`, INDEX_BYTES)
    if (bytes.length < INDEX_BYTES)
      return yield* failed('log-index-unreadable', 'the log index is too short', 'Start the server that owns the database, then try again.')
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    // A writer updates the two headers one after the other: different means "read again".
    if (hex(bytes.subarray(0, 48)) !== hex(bytes.subarray(48, 96)) || view.getUint8(12) !== 1 || view.getUint32(0, true) !== INDEX_VERSION)
      return yield* failed(
        'log-index-unreadable',
        'the log index stayed inconsistent or has an unknown version',
        'Try again; if it repeats, compare the SQLite version with the one this command knows.',
      )

    return { frames: view.getUint32(16, true), moved: view.getUint32(96, true), salt: hex(bytes.subarray(32, 40)) }
  }).pipe(Effect.retry({ times: 50, schedule: Schedule.spaced('10 millis') }))

/** Writes the size `source` has now into an open file, from where that file stands. */
const pour = Effect.fn('database copy pour')(function* (file: FileSystem.File, source: string, atHalf: Effect.Effect<void, never, Stdio.Stdio>) {
  const fs = yield* FileSystem.FileSystem
  const size = Number((yield* fs.stat(source)).size)
  let written = 0
  let paused = false
  if (size > 0)
    yield* fs.stream(source, { chunkSize: CHUNK, bytesToRead: size }).pipe(
      Stream.runForEach(chunk =>
        Effect.gen(function* () {
          if (!paused && written + chunk.length > size / 2) {
            paused = true
            yield* atHalf
          }
          yield* file.writeAll(chunk)
          written += chunk.length
        }),
      ),
    )
  if (written !== size) return yield* failed('copy-short', `${written} of ${size} bytes were read from ${source}`, 'Try again.')
})

/**
 * `beganAnew` says that the source is another file by now than the one just read. It is then read once more, into the
 * same open file: nothing is removed by its name, which could lead to the live log if the folder was swapped.
 */
const copyStream = (
  source: string,
  target: string,
  atHalf: Effect.Effect<void, never, Stdio.Stdio>,
  beganAnew: Effect.Effect<boolean, PlatformError.PlatformError, FileSystem.FileSystem>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const file = yield* (yield* FileSystem.FileSystem).open(target, { flag: 'wx', mode: OWNER_ONLY })
      yield* pour(file, source, atHalf)
      if (yield* beganAnew) {
        yield* file.truncate(0)
        yield* pour(file, source, Effect.void)
        if (yield* beganAnew) return yield* failed('log-restarted', 'the live log began anew twice while it was copied', 'Start the backup again.')
      }
      yield* file.sync
    }),
  )

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' }))
      const [said, code] = yield* Effect.all([child.stderr.pipe(Stream.decodeText(), Stream.mkString), child.exitCode], { concurrency: 'unbounded' })

      return { said, code: Number(code) }
    }),
  ).pipe(Effect.mapError(error => failed('clone-refused', `${command} could not run: ${error.message}`, 'Use --way stream.')))

const copyClone = (source: string, target: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Without the developer tools `/usr/bin/python3` is a stub that opens an install window: asked first, never started.
      const tools = yield* run('/usr/bin/xcode-select', ['-p'])
      if (tools.code !== 0) return yield* failed('clone-refused', 'this Mac has no developer tools, whose python3 makes the clone', 'Use --way stream.')
      const { code, said } = yield* run('/usr/bin/python3', ['-I', '-c', CLONE, source, target])
      if (code !== 0)
        return yield* failed(
          'clone-refused',
          `${source}: ${said.trim()} (exit ${code})`,
          'Use --way stream, or a backup folder on the same APFS disk as the database.',
        )
      yield* (yield* (yield* FileSystem.FileSystem).open(target, { flag: 'r+' })).sync
    }),
  )

/** `copy`: the bytes of one database and its log, into a folder that is already there. */
export const copyBytes = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const database = option(args, 'database')
    const wal = option(args, 'wal')
    const outDir = option(args, 'out-dir')
    const identity = option(args, 'out-identity')
    const way = option(args, 'way')
    if (database === undefined || wal === undefined || outDir === undefined || identity === undefined || (way !== 'stream' && way !== 'clone'))
      return yield* failed(
        'bad-option',
        '--database, --wal <file>|none, --out-dir, --out-identity and --way stream|clone are required',
        'Start the backup with `notre backup create`.',
      )

    const pauses = new Set((option(args, 'pause-at') ?? '').split(','))
    const gates = yield* Queue.unbounded<'go'>()
    const parentGone = (yield* stdinLines).pipe(
      Stream.runForEach(line => (line.trim() === 'go' ? Queue.offer(gates, 'go') : Effect.void)),
      Effect.andThen(Effect.fail(failed('parent-gone', 'the process that started the copy ended', 'Start the backup again.'))),
    )
    const pause = (at: string) => (pauses.has(at) ? Effect.andThen(emit({ event: 'pause', at }), Effect.asVoid(Queue.take(gates))) : Effect.void)

    const ours = Effect.flatMap(stillThere(outDir, identity), same => (same ? Effect.void : Effect.fail(folderSwapped(outDir))))

    const one = (source: string, atHalf: Effect.Effect<void, never, Stdio.Stdio>) =>
      Effect.gen(function* () {
        yield* ours
        const target = path.join(outDir, path.basename(source))
        const freeBefore = yield* freeBytes(outDir)
        // A log whose frames were all in the database may begin anew once under a held read. Read in the middle of that,
        // its bytes belong to two logs: the second reading has one. A clone takes one moment and needs no second look.
        const beganAnew =
          source === wal ? Effect.map(Effect.all([logName(target), logName(source)]), ([copied, live]) => copied !== live) : Effect.succeed(false)
        yield* way === 'stream' ? copyStream(source, target, atHalf, beganAnew) : copyClone(source, target)
        const bytes = Number((yield* fs.stat(target)).size)
        yield* emit({ event: 'copied', file: path.basename(source), bytes, way, freeBefore, freeAfter: yield* freeBytes(outDir) })

        return target
      })

    const work = Effect.gen(function* () {
      if (wal !== 'none') yield* emit({ event: 'log-mark', ...(yield* logMark(database)) })
      // A failed print would leave the parent waiting: it is a defect, not a pause to skip.
      yield* one(database, Effect.orDie(pause('db-half')))
      if (wal !== 'none') {
        yield* pause('before-wal')
        const name = yield* logName(yield* one(wal, Effect.orDie(pause('wal-half'))))
        yield* emit({ event: 'log-copied', salt: name })
      }
      yield* emit({ event: 'copy-done' })
    })
    yield* Effect.raceFirst(work, parentGone)
  }).pipe(
    Effect.scoped,
    Effect.catch(error =>
      endFailed(error instanceof CopyFailed ? { reason: error.reason, detail: error.detail, hint: error.hint } : { detail: String(error) }),
    ),
  )
