import { Kernel } from '@maocode/kernel'
import { Deferred, Duration, Effect, Option, PlatformError, Ref, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import type { CliOutput, ProfileEnvironment } from './drivers.ts'
import { ShellCommands } from './drivers.ts'

/** Bounded output kept per stream: enough for a status or usage reply, never a whole session or one unbounded line. */
const maxLines = 200
const maxLineBytes = 64 * 1024
const maxCapturedBytes = 1024 * 1024

/** What one stream kept so far: the line it is in, whether that line went past its cap, and the bytes it emitted. */
interface LineBuffer {
  readonly line: Uint8Array
  readonly truncated: boolean
  readonly captured: number
}

const emptyLineBuffer = (): LineBuffer => ({ line: new Uint8Array(0), truncated: false, captured: 0 })

const concatBytes = (left: Uint8Array, right: Uint8Array) => {
  const merged = new Uint8Array(left.length + right.length)
  merged.set(left)
  merged.set(right, left.length)
  return merged
}

/**
 * Splits child output on newlines without buffering a line past `maxLineBytes` or a stream past `maxCapturedBytes`: a
 * child that writes 144 MB in 2 s with no newline must not grow this process's heap (2026-11-26).
 */
const splitBounded = (state: LineBuffer, chunk: Uint8Array): readonly [LineBuffer, ReadonlyArray<string>] => {
  const decoder = new TextDecoder()
  const lines: string[] = []
  let line = state.line
  let truncated = state.truncated
  let captured = state.captured
  const emit = () => {
    if (line.length === 0) return
    const room = maxCapturedBytes - captured
    const kept = line.length <= room ? line : line.subarray(0, room)
    if (kept.length === 0) return
    lines.push(decoder.decode(kept))
    captured += kept.length
  }
  let offset = 0
  while (offset < chunk.length) {
    const newline = chunk.indexOf(10, offset)
    const end = newline === -1 ? chunk.length : newline
    if (!truncated) {
      const segment = chunk.subarray(offset, end)
      const room = maxLineBytes - line.length
      line = concatBytes(line, segment.length <= room ? segment : segment.subarray(0, room))
      truncated = segment.length > room
    }
    if (newline === -1) break
    emit()
    line = new Uint8Array(0)
    truncated = false
    offset = newline + 1
  }
  return [{ line, truncated, captured }, lines]
}

/** The last line of a stream without a trailing newline, cut and capped like every other line. */
const flushBounded = (state: LineBuffer): ReadonlyArray<string> => {
  if (state.line.length === 0) return []
  const room = maxCapturedBytes - state.captured
  const kept = state.line.length <= room ? state.line : state.line.subarray(0, room)
  return kept.length === 0 ? [] : [new TextDecoder().decode(kept)]
}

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
            Stream.mapAccum(emptyLineBuffer, splitBounded, { onHalt: flushBounded }),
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

const capturedLines = (text: string) => {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const lines: string[] = []
  let captured = 0
  for (const line of text.split('\n')) {
    if (line === '' || lines.length >= maxLines || captured >= maxCapturedBytes) continue
    const kept = encoder.encode(line).subarray(0, Math.min(maxLineBytes, maxCapturedBytes - captured))
    if (kept.length === 0) continue
    lines.push(decoder.decode(kept))
    captured += kept.length
  }
  return lines
}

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
      return { exitCode: decoded.result.exitCode, stdout: capturedLines(decoded.result.stdout), stderr: capturedLines(decoded.result.stderr) }
    }).pipe(Effect.withSpan('account cli remote run', { attributes: { binary: call.binary, worker: workerId } })),
})

/** Where an account's CLI runs: here, attached to this terminal, or on a fleet worker. */
export class CliRunners {
  static readonly local = localRunner
  static readonly interactive = interactive
  static readonly fleet = fleetRunner
}
