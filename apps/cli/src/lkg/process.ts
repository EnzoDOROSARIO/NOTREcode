import { Duration, Effect, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

export interface Captured {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/**
 * Runs a command to completion and collects both streams. Bounded: past `timeout` the child is killed and the result is
 * exit code -1 with the reason on stderr, so a hung candidate fails its check instead of hanging the gate.
 */
export const capture = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly timeout?: Duration.Input
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const collected = Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(options.command, [...options.args], { cwd: options.cwd, env: { ...options.env }, extendEnv: true, stdin: 'ignore' }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Captured
      }),
    )
    const timeout = options.timeout ?? '60 seconds'
    const result = yield* collected.pipe(
      Effect.timeoutOption(timeout),
      Effect.catch(error => Effect.succeed(Option.some({ stdout: '', stderr: String(error), exitCode: -1 } satisfies Captured))),
    )
    return Option.getOrElse(result, (): Captured => ({
      stdout: '',
      stderr: `timed out after ${Duration.format(Duration.fromInputUnsafe(timeout))}`,
      exitCode: -1,
    }))
  })

/** `a b 'c d'`: arguments as a person would retype them in a POSIX shell. */
export const shellQuote = (args: ReadonlyArray<string>) => args.map(arg => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)).join(' ')
