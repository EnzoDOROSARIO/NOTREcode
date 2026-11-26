import { SecretBackendFailure } from '@maocode/runtime-contracts/secret-backends'
import { Config, Duration, Effect, FileSystem, Option, Path, Redacted, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** The most output one backend command may produce: a value, a list of names, a one-line error. Never a whole dump. */
const maxOutputBytes = 64 * 1024

const timeout = Duration.seconds(10)

/** What to write on stdin, still redacted here: the stream builds the text only when the child is spawned. */
interface RunInput {
  readonly value: Redacted.Redacted<string>
  /** How many times the value is written: `/usr/bin/security add-generic-password -w` reads it twice. */
  readonly repeat?: number | undefined
  /** Whether each write ends in a newline (`security` reads lines; `secret-tool store` takes the raw stream). */
  readonly newline?: boolean | undefined
}

export interface RunOptions {
  /** The backend the failure names (`keychain`, `secret-service`). */
  readonly backend: string
  readonly args: ReadonlyArray<string>
  /** The value reaches the child here and nowhere else: never in `args`, never in a span. */
  readonly stdin?: RunInput | undefined
  /** The one command that makes this store usable, named when the binary cannot be started or hangs. */
  readonly next: string
}

export interface RunResult {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
}

/**
 * Whether a command is on `PATH`: each directory is checked for the name. Presence only (a probe never starts the
 * program), never used to decide whether a value may be read.
 */
export const binaryOnPath = (binary: string): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // A PATH that cannot be read means "not found here": a probe may not fail, and `missing` names the install step.
    const searchPath = yield* Config.option(Config.String('PATH')).pipe(Effect.catchTag('ConfigError', () => Effect.succeed(Option.none<string>())))
    const directories = Option.getOrElse(searchPath, () => '')
      .split(':')
      .filter(directory => directory.length > 0)
    const found = yield* Effect.forEach(directories, directory => fs.exists(path.join(directory, binary)).pipe(Effect.orElseSucceed(() => false)), {
      concurrency: 'unbounded',
    })
    return found.some(Boolean)
  })

/** Bounded text from one stream, so a chatty command cannot grow this process's heap. */
const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => '',
      (text, chunk) => (text.length >= maxOutputBytes ? text : (text + chunk).slice(0, maxOutputBytes)),
    ),
  )

/**
 * Runs one store's command by its absolute path (or a PATH name such as `secret-tool`), with the value only on stdin:
 * bounded output, a ten second bound, and a failure that names the command that would fix the store. A non-zero exit is
 * the caller's answer (44 is "not found" to `/usr/bin/security`, 1 to `secret-tool`), not a failure of this function.
 */
export const run = (
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  binary: string,
  options: RunOptions,
): Effect.Effect<RunResult, SecretBackendFailure> =>
  Effect.gen(function* () {
    const fail = (message: string) => new SecretBackendFailure({ backend: options.backend, message, hint: options.next })
    const encoder = new TextEncoder()
    const stdin =
      options.stdin === undefined
        ? ('ignore' as const)
        : {
            // `Stream.suspend`: the plain text exists only while the child reads, and never in this process's argv.
            stream: Stream.suspend(() => {
              const text = Redacted.value(options.stdin!.value)
              const repeat = options.stdin!.repeat ?? 1
              const lines = Array.from({ length: repeat }, () => encoder.encode(options.stdin!.newline === false ? text : `${text}\n`))
              return Stream.fromIterable(lines)
            }),
          }
    const handle = yield* spawner
      .spawn(ChildProcess.make(binary, [...options.args], { stdin, stdout: 'pipe', stderr: 'pipe', forceKillAfter: '1 second' }))
      .pipe(Effect.mapError(() => fail(`could not start ${binary}`)))
    const [stdout, stderr, exitCode] = yield* Effect.all([collect(handle.stdout), collect(handle.stderr), handle.exitCode], { concurrency: 'unbounded' }).pipe(
      Effect.mapError(() => fail(`${binary} could not be read`)),
    )
    return { exitCode: Number(exitCode), stdout, stderr }
  }).pipe(
    // The child's handle lives in its own scope, closed here: a backend operation carries no requirement of its own.
    Effect.scoped,
    Effect.timeoutOption(timeout),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new SecretBackendFailure({ backend: options.backend, message: `${binary} did not answer within ${Duration.format(timeout)}`, hint: options.next }),
          ),
        onSome: Effect.succeed,
      }),
    ),
    Effect.withSpan('secret backend run', { attributes: { backend: options.backend, 'args.count': options.args.length } }),
  )
