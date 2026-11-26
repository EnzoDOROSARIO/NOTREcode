import { Kernel } from '@maocode/kernel'
import { Deferred, Duration, Effect, Option, PlatformError, Ref, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import type { CliOutput, ProfileEnvironment } from './drivers.ts'
import { ShellCommands } from './drivers.ts'

/** Bounded output kept per stream: enough for a status or usage reply, never a whole session. */
const maxLines = 200

interface CliCall {
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly environment: ProfileEnvironment
  readonly cwd?: string | undefined
  /** Lines written to stdin, which then stays open until `done` matches or the process exits. */
  readonly stdin?: ReadonlyArray<string> | undefined
  readonly done?: ((line: string) => boolean) | undefined
  readonly timeout: Duration.Input
}

/** Why a CLI could not answer. Messages name the binary and the next step, never its output. */
class CliUnavailable extends Schema.TaggedError<CliUnavailable>()('CliUnavailable', {
  message: Schema.String,
  hint: Schema.String,
  /** The call ran out of its bound instead of answering: a reading can report `unknown` rather than fail the command. */
  timedOut: Schema.optionalKey(Schema.Boolean),
}) {}

export interface CliRunner {
  readonly run: (call: CliCall) => Effect.Effect<CliOutput, CliUnavailable, Kernel>
}

const environmentOf = (environment: ProfileEnvironment): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(environment).map(([name, value]) => [name, value ?? undefined]))

const bounded = (lines: Ref.Ref<ReadonlyArray<string>>, line: string) =>
  Ref.update(lines, current => (current.length >= maxLines ? current : [...current, line]))

/** Runs the CLI here: the profile is selected by environment only, the process is killed when the call ends. */
const localRunner = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service']): CliRunner => ({
  run: call =>
    Effect.scoped(
      Effect.gen(function* () {
        const encoder = new TextEncoder()
        const stdin =
          call.stdin === undefined
            ? ('ignore' as const)
            : { stream: Stream.fromIterable(call.stdin.map(line => encoder.encode(`${line}\n`))), endOnDone: false }
        const handle = yield* spawner
          .spawn(
            ChildProcess.make(call.binary, [...call.args], {
              cwd: call.cwd,
              env: environmentOf(call.environment),
              extendEnv: true,
              stdin,
              stdout: 'pipe',
              stderr: 'pipe',
              forceKillAfter: '1 second',
            }),
          )
          .pipe(
            Effect.mapError(
              () =>
                new CliUnavailable({
                  message: `could not start ${call.binary}`,
                  hint: `Install ${call.binary} and put it on PATH, or set the plugin's cli.<kind>.binary option to its absolute path.`,
                }),
            ),
          )
        const stdout = yield* Ref.make<ReadonlyArray<string>>([])
        const stderr = yield* Ref.make<ReadonlyArray<string>>([])
        const answered = yield* Deferred.make<void>()
        const drain = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>, into: Ref.Ref<ReadonlyArray<string>>, watch: boolean) =>
          stream.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.runForEach(line =>
              Effect.andThen(bounded(into, line), watch && call.done?.(line) === true ? Deferred.succeed(answered, undefined) : Effect.void),
            ),
            Effect.catchIf(PlatformError.isPlatformError, () => Effect.void),
          )
        const exited = Effect.all([handle.exitCode, drain(handle.stdout, stdout, true), drain(handle.stderr, stderr, false)], {
          concurrency: 'unbounded',
        }).pipe(
          Effect.map(([code]) => Option.some(Number(code))),
          Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(Option.none<number>())),
        )
        const outcome = yield* Effect.raceFirst(
          exited.pipe(Effect.map(code => ({ _tag: 'Exited' as const, code }))),
          Deferred.await(answered).pipe(Effect.as({ _tag: 'Answered' as const })),
        ).pipe(Effect.timeoutOption(call.timeout))
        if (Option.isNone(outcome))
          return yield* new CliUnavailable({
            message: `${call.binary} did not answer within ${Duration.format(Duration.fromInputUnsafe(call.timeout))}`,
            hint: `Run the command by hand in the account's profile to see what it waits for (a first-run prompt, an update), or raise the plugin's probeTimeoutMs option.`,
            timedOut: true,
          })
        return {
          exitCode: outcome.value._tag === 'Exited' ? Option.getOrNull(outcome.value.code) : null,
          stdout: yield* Ref.get(stdout),
          stderr: yield* Ref.get(stderr),
        }
      }),
    ).pipe(Effect.withSpan('account cli run', { attributes: { binary: call.binary, 'args.count': call.args.length } })),
})

/** Runs the login command attached to this process's terminal, so the CLI's own prompts and browser hand-off work. */
const interactive = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], call: Omit<CliCall, 'stdin' | 'done'>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(call.binary, [...call.args], {
          cwd: call.cwd,
          env: environmentOf(call.environment),
          extendEnv: true,
          stdin: 'inherit',
          stdout: 'inherit',
          stderr: 'inherit',
        }),
      )
      return Number(yield* handle.exitCode)
    }),
  ).pipe(
    Effect.timeoutOption(call.timeout),
    Effect.mapError(
      () =>
        new CliUnavailable({
          message: `could not run ${call.binary} interactively`,
          hint: `Install ${call.binary}, or use mode: 'instructions' and run the returned command yourself.`,
        }),
    ),
    Effect.withSpan('account cli login', { attributes: { binary: call.binary } }),
  )

const FleetRunReply = Schema.Struct({
  result: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), stdout: Schema.String, stderr: Schema.String }),
})
const decodeFleetReply = Schema.decodeUnknownEffect(FleetRunReply)

const splitBounded = (text: string) =>
  text
    .split('\n')
    .filter(line => line !== '')
    .slice(0, maxLines)

/**
 * Runs the CLI on a fleet worker through `fleet.run` (called by id, so the fleet plugin stays optional). One shell
 * command, no open stdin: good for status, not for the quota exchanges.
 */
const fleetRunner = (workerId: string): CliRunner => ({
  run: call =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      if (call.stdin !== undefined)
        return yield* new CliUnavailable({
          message: `this exchange keeps ${call.binary}'s stdin open, which fleet.run does not support`,
          hint: 'Read it on the worker itself, or add the account on this machine.',
        })
      const command = ShellCommands.script({ environment: call.environment, command: [call.binary, ...call.args] })
      const reply = yield* kernel
        .invokeEncoded('fleet.run', { command, workerId, placement: 'remote', timeoutMs: Duration.toMillis(Duration.fromInputUnsafe(call.timeout)) })
        .pipe(
          Effect.mapError(
            error =>
              new CliUnavailable({
                message: `fleet.run on worker ${workerId} failed (${error._tag})`,
                hint:
                  error._tag === 'ResolutionError'
                    ? 'Load the fleet plugin so remote accounts can run, or set the account host to local.'
                    : `Check that worker ${workerId} is connected (fleet.workers) and has ${call.binary} installed.`,
              }),
          ),
        )
      const decoded = yield* decodeFleetReply(reply).pipe(
        Effect.mapError(() => new CliUnavailable({ message: 'fleet.run answered in an unknown shape', hint: 'Update the fleet plugin.' })),
      )
      return { exitCode: decoded.result.exitCode, stdout: splitBounded(decoded.result.stdout), stderr: splitBounded(decoded.result.stderr) }
    }).pipe(Effect.withSpan('account cli remote run', { attributes: { binary: call.binary, worker: workerId } })),
})

/** Where an account's CLI runs: here, attached to this terminal, or on a fleet worker. */
export class CliRunners {
  static readonly local = localRunner
  static readonly interactive = interactive
  static readonly fleet = fleetRunner
}
