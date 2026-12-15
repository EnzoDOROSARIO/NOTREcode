import { boundedOutput } from '@notrecode/kernel/bounded-output'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, type PlatformError, Stream } from 'effect'
import { TailscaleUnavailable } from './contracts.ts'
import { notInstalledHint } from './hints.ts'

/** One `tailscale` invocation: the static span label (never an argv value), its arguments, and the timeout it lives under. */
export interface TailscaleCall {
  readonly label: string
  readonly args: ReadonlyArray<string>
  /** Bytes piped to the child (`Taildrop`); omitted means no stdin at all. */
  readonly stdin?: Uint8Array | undefined
  readonly timeoutSeconds: number
}

/** What one invocation answered: the exit code, the whole stdout (a `--json` document) and the last 4 000 bytes of stderr. */
export interface TailscaleOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

// A real tailnet's `status --json` runs 1.5 KB a machine (15 KB for 11 on the owner's Mac): stdout is decoded whole, so
// its bound only stops a runaway child; stderr keeps the tail that says why a call failed.
const boundedStdout = boundedOutput({ maxBytes: 16_000_000 })
const boundedStderr = boundedOutput({ maxBytes: 4_000 })

/** The JSON document a `--json` call printed, after the warning or health lines some tailscale builds print before it. */
export const jsonDocumentOf = (stdout: string): string => {
  const start = stdout.search(/^\s*[{[]/mu)
  return start === -1 ? stdout : stdout.slice(start)
}

const describePlatformError = (error: PlatformError.PlatformError): string =>
  error.reason._tag === 'NotFound' ? 'the tailscale program was not found' : `${error.message}`

const failed = (reason: TailscaleUnavailable['reason'], message: string, hint: string) => new TailscaleUnavailable({ reason, message, hint })

/**
 * The one place this plugin runs `tailscale`: a real child through `effect/process`, bounded output, and the call's own
 * timeout. The plugin never runs `funnel`, `up`, `down`, `set` or an ACL call: only `status`, `serve` and `file cp` reach
 * here. A missing program is the typed `not-installed` answer, not a raw platform error.
 */
export const makeTailscaleCli = (options: { readonly binary: string }) => {
  const run = (call: TailscaleCall): Effect.Effect<TailscaleOutput, TailscaleUnavailable, ChildProcessSpawner.ChildProcessSpawner> =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const collected = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(options.binary, [...call.args], {
              extendEnv: true,
              stdin: call.stdin === undefined ? 'ignore' : 'pipe',
              stdout: 'pipe',
              stderr: 'pipe',
              forceKillAfter: '1 second',
            }),
          )
          if (call.stdin !== undefined) yield* Stream.run(Stream.make(call.stdin), handle.stdin).pipe(Effect.ignore, Effect.forkScoped)
          const [exitCode, stdout, stderr] = yield* Effect.all([handle.exitCode, boundedStdout.capture(handle.stdout), boundedStderr.capture(handle.stderr)], {
            concurrency: 'unbounded',
          })

          return { exitCode: Number(exitCode), stdout, stderr }
        }),
      ).pipe(
        Effect.mapError(error => failed('not-installed', `notrecode could not run ${options.binary}: ${describePlatformError(error)}`, notInstalledHint)),
        Effect.timeoutOption(Duration.seconds(call.timeoutSeconds)),
        Effect.flatMap(output =>
          output._tag === 'Some'
            ? Effect.succeed(output.value)
            : Effect.fail(
                failed(
                  'timeout',
                  `${call.label} did not finish in ${call.timeoutSeconds}s`,
                  `Run \`tailscale ${call.label}\` by hand to see why; a paused tailscaled or an unreachable control server makes it hang.`,
                ),
              ),
        ),
      )

      return collected
    }).pipe(
      Effect.withSpan(`tailscale ${call.label}`),
      Effect.tap(output => Effect.annotateCurrentSpan({ exitCode: output.exitCode, stdoutBytes: output.stdout.length, stderrBytes: output.stderr.length })),
    )

  return { run }
}
