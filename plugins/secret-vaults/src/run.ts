import { SecretBackendFailure } from '@maocode/runtime-contracts/secret-backends'
import { Duration, Effect, Option, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

/** The most output one vault command may produce: a value, a version line, a one-line error. Never a whole dump. */
const maxOutputBytes = 64 * 1024

const timeout = Duration.seconds(10)

export interface VaultRunOptions {
  /** The backend the failure names (`op`, `bw`, …). */
  readonly backend: string
  /** The absolute binary path `findOnPath` answered. */
  readonly binary: string
  readonly args: ReadonlyArray<string>
  /** The environment the child sees: the vault session (`BW_SESSION`, `OP_SERVICE_ACCOUNT_TOKEN`, …) comes from here. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** The one command that makes this vault usable, named when it cannot be started or hangs. */
  readonly next: string
}

export interface VaultRunResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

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
 * Runs one vault command: absolute binary, no stdin, bounded output, a ten second bound, and a failure that names the
 * command that would fix the vault. A non-zero exit is the caller's answer (the CLIs' "no such item" code), not a
 * failure of this function; the value only ever arrives on stdout and is never logged or put in a span.
 */
export const runVault = (
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  options: VaultRunOptions,
): Effect.Effect<VaultRunResult, SecretBackendFailure> =>
  Effect.gen(function* () {
    const fail = (message: string) => new SecretBackendFailure({ backend: options.backend, message, hint: options.next })
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(options.binary, [...options.args], {
          env: options.env,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          forceKillAfter: '1 second',
        }),
      )
      .pipe(Effect.mapError(() => fail(`could not start ${options.binary}`)))
    const [stdout, stderr, exitCode] = yield* Effect.all([collect(handle.stdout), collect(handle.stderr), handle.exitCode], {
      concurrency: 'unbounded',
    }).pipe(Effect.mapError(() => fail(`${options.binary} could not be read`)))
    return { exitCode: Number(exitCode), stdout, stderr }
  }).pipe(
    // The child's handle lives in its own scope, closed here: a backend operation carries no requirement of its own.
    Effect.scoped,
    Effect.timeoutOption(timeout),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new SecretBackendFailure({ backend: options.backend, message: `${options.binary} did not answer in time`, hint: options.next })),
        onSome: Effect.succeed,
      }),
    ),
    Effect.withSpan('secret vault run', { attributes: { backend: options.backend, 'args.count': options.args.length } }),
  )
