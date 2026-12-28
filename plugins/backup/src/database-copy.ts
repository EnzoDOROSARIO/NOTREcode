import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { BackupFailed } from './backup-contracts.ts'
import { Child } from './child-command.ts'

/** How this installation starts a process of its own: what the plugin and the gate's child read from their host. */
export interface ChildStarter {
  readonly service: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly execPath: string
  /** The script this runtime was started with (`Host.script`): how a shipped bundle re-enters itself (`child-command.ts`). */
  readonly script?: string | undefined
  /** `Host.platform`: only macOS is asked for a file clone. */
  readonly platform: string
}

type Way = 'clone' | 'stream'

const gigabyte = 1024 ** 3

/** The live database is held for one read while its bytes are copied. A clone takes milliseconds, a whole copy its size. */
const holdSeconds = (way: Way, databaseBytes: number) => 60 + (way === 'clone' ? 0 : Math.ceil(databaseBytes / 20_000_000))

const Answer = Schema.Union([
  Schema.Struct({ event: Schema.Literal('result'), database: Schema.String, sha256: Schema.String, lowSpaceSeen: Schema.Boolean }),
  Schema.Struct({
    event: Schema.Literal('failed'),
    reason: Schema.String,
    detail: Schema.String,
    hint: Schema.String,
    /** What stayed on the disk. A copy that stayed stops every later backup until a person decides about it. */
    left: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
])
const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))

/** Tells the child that its copy is no longer needed (the end of its stdin), and gives it a moment to remove it. */
const letGo = (handle: ChildProcessSpawner.ChildProcessHandle) =>
  Stream.run(Stream.empty, handle.stdin).pipe(Effect.andThen(handle.exitCode), Effect.timeout('10 seconds'), Effect.ignore)

/**
 * A checked copy of the live database, there until the surrounding scope closes.
 *
 * A process of its own makes it (`copy-take.ts`), never this one: closing any raw handle on a database file drops the
 * SQLite locks its process holds, and this may be the server. It is let go of, not killed: when the caller ends, a copy
 * still being made is cleared away, and one being checked is checked to its end, so no copy stays without an answer.
 */
export const databaseCopy = Effect.fn('database copy')(function* (options: {
  readonly home: string
  readonly sqlite: string
  readonly databaseBytes: number
  /** Names the copy's folder; unique per attempt. */
  readonly name: string
  readonly starter: ChildStarter
  readonly minFreeBytes: number
  /** What the caller writes beside the copy afterwards. */
  readonly reserveBytes: number
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { starter } = options
  const child = yield* Child.of({ entry: Child.copy, execPath: starter.execPath, script: starter.script })
  if (child === undefined)
    return yield* new BackupFailed({
      message: 'this build cannot copy the database in a child: it ships neither database-copy-main.ts beside its modules nor a bundle to re-enter',
      hint: 'Reinstall NOTREcode, then retry.',
    })
  const folder = path.join(options.home, 'backups', 'copies')
  yield* fs
    .makeDirectory(folder, { recursive: true, mode: 0o700 })
    .pipe(
      Effect.mapError(
        error => new BackupFailed({ message: `could not create ${folder}: ${error.message}`, hint: 'Check the permissions of the home directory.' }),
      ),
    )

  const start = (way: Way) =>
    starter.service
      .spawn(
        ChildProcess.make(
          'nice',
          [
            '-n',
            '19',
            child.execPath,
            '--no-warnings',
            ...child.args,
            'take',
            '--quick',
            '--database',
            options.sqlite,
            '--out',
            path.join(folder, options.name),
            '--way',
            way,
            '--min-free-gb',
            String(options.minFreeBytes / gigabyte),
            '--reserve-bytes',
            String(options.reserveBytes),
            '--max-hold-seconds',
            String(holdSeconds(way, options.databaseBytes)),
          ],
          { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', detached: true },
        ),
      )
      .pipe(
        Effect.tap(handle => handle.unref),
        Effect.mapError(
          error => new BackupFailed({ message: `could not start the database copy: ${error.message}`, hint: 'Check that `nice` is on PATH, then retry.' }),
        ),
      )

  const take = (way: Way) =>
    Effect.gen(function* () {
      const handle = yield* Effect.acquireRelease(start(way), letGo)
      const answer = yield* handle.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map(line => decodeAnswer(line)),
        Stream.filter(Option.isSome),
        Stream.runHead,
        Effect.map(Option.flatten),
        Effect.timeoutOption('2 hours'),
        Effect.map(Option.flatten),
        Effect.orElseSucceed(() => Option.none<typeof Answer.Type>()),
      )
      if (Option.isSome(answer) && answer.value.event === 'result') return answer.value
      // Its lock is free only once it ended, and the next way needs that lock.
      yield* letGo(handle)

      return yield* Option.match(answer, {
        onNone: () =>
          new BackupFailed({
            message: 'the database copy ended without an answer',
            hint: `Retry. If it repeats, look in ${folder} for a copy marked "not verified".`,
            reason: 'copy-ended',
          }),
        onSome: said =>
          said.event === 'failed'
            ? said.left === undefined || said.left.length === 0
              ? new BackupFailed({ message: said.detail, hint: said.hint, reason: said.reason })
              : new BackupFailed({
                  message: `${said.reason}: ${said.detail}. The copy stays in ${said.left[0]}`,
                  hint: said.hint,
                  reason: 'unverified-copy-waiting',
                })
            : new BackupFailed({ message: 'the database copy answered twice', hint: 'Retry.', reason: 'copy-ended' }),
      })
    })

  const copy = yield* starter.platform === 'darwin'
    ? take('clone').pipe(
        Effect.catchIf(
          error => error.reason === 'clone-refused',
          () => take('stream'),
        ),
      )
    : take('stream')
  yield* Effect.annotateCurrentSpan({ lowSpaceSeen: copy.lowSpaceSeen })

  return { file: copy.database, sha256: copy.sha256, check: 'quick' as const, lowSpaceSeen: copy.lowSpaceSeen }
})
