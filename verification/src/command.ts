import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CheckFailure } from './check.ts'

export interface CommandOptions {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  /** Added to the inherited environment: the runner's own variables stay visible, as in a shell. */
  readonly env?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
}

export interface CommandResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface BinaryOptions {
  readonly name: string
  readonly repoRoot: string
  readonly env: Readonly<Record<string, string | undefined>>
}

const defaultTimeoutMs = 120_000

/** Processes, scratch space and the environment: the small toolbox every check runs on. */
export class Commands {
  /**
   * Runs one command and returns its output, failing with `CheckFailure` when it cannot start or times out. The child is
   * killed when the check's scope closes (`forceKillAfter`), so a timed-out provider call does not outlive the run.
   */
  static run(options: CommandOptions) {
    return Effect.scoped(
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const handle = yield* spawner
          .spawn(
            ChildProcess.make(options.command, options.args, {
              env: { ...Commands.env(), ...options.env },
              extendEnv: false,
              ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
              forceKillAfter: '2 seconds',
            }),
          )
          .pipe(
            Effect.mapError(
              error =>
                new CheckFailure({
                  message: `${options.command} could not start: ${error.message}`,
                  hint: 'Install it, or put it on PATH (the report says which requirement was missing).',
                }),
            ),
          )
        const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
        const [exitCode, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.timeout(`${timeoutMs} millis`),
          Effect.mapError(
            () =>
              new CheckFailure({
                message: `${options.command} ${options.args.join(' ')} did not finish in ${timeoutMs} ms`,
                hint: 'Run it by hand; if it needs longer, raise the timeout in the check module.',
              }),
          ),
        )
        return { exitCode: Number(exitCode), stdout, stderr } satisfies CommandResult
      }),
    )
  }

  /**
   * Wraps a platform effect (a file write, a temp directory) so its `PlatformError` becomes the check's own failure: the
   * report then says what the check was trying to do, and every check keeps one error type.
   */
  static asCheck<A, E, R>(effect: Effect.Effect<A, E, R>, message: string, hint?: string) {
    return Effect.mapError(
      effect,
      error =>
        new CheckFailure({
          message: `${message}: ${error instanceof Error ? error.message : String(error)}`,
          ...(hint === undefined ? {} : { hint }),
        }),
    )
  }

  /** A temp directory for a check, cleaned up when the check's scope closes. */
  static tempDirectory(prefix: string) {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return yield* Commands.asCheck(fs.makeTempDirectoryScoped({ prefix }), 'could not create a temp directory')
    })
  }

  /**
   * The inherited environment. `process.env` is a global, not a `node:` import: Effect has no service that lists
   * variables, and requirement probing has to see a name that may be absent.
   */
  static env(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [name, value] of Object.entries(globalThis.process.env)) if (value !== undefined) env[name] = value
    return env
  }

  /** Where a binary lives: this repository's `node_modules/.bin`, then `PATH` (with Windows extensions). */
  static findBinary(options: BinaryOptions) {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const extensions = globalThis.process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
      for (const extension of extensions) {
        const candidate = path.join(options.repoRoot, 'node_modules', '.bin', `${options.name}${extension}`)
        if (yield* fs.exists(candidate)) return candidate
      }
      // `Path` has no `delimiter` in Effect 4.1; the platform's own separator is the same value.
      const separator = globalThis.process.platform === 'win32' ? ';' : ':'
      for (const directory of (options.env['PATH'] ?? '').split(separator).filter(each => each !== ''))
        for (const extension of extensions) {
          const candidate = path.join(directory, `${options.name}${extension}`)
          if (yield* fs.exists(candidate)) return candidate
        }
      return undefined
    })
  }
}
