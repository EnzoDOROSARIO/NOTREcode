import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makeOscScanner, type TerminalNotification } from '@maocode/inbox/osc'
import { Effect, PlatformError, Ref, Stream } from 'effect'
import { ExternalAgentFailure, type ExternalEvent, type ExternalProtocol } from './contracts.ts'

/** stderr kept for the run's reason line: enough for the CLI's own error, never the whole transcript. */
const stderrLines = 20

const tail = (lines: ReadonlyArray<string>) => lines.slice(-stderrLines).join('\n')

export interface ProcessRequest<E> {
  readonly binary: string
  /** Extra arguments from the runtime settings, before the protocol's own flags. */
  readonly extraArgs: ReadonlyArray<string>
  readonly cwd: string
  /** Selects the account's CLI profile: a string sets a variable, null removes an inherited one. */
  readonly environment: Readonly<Record<string, string | null>>
  readonly protocol: ExternalProtocol
  readonly prompt: string
  readonly sessionId: string | null
  /** Registers the way to stop the CLI, before it can produce output. */
  readonly register: (kill: Effect.Effect<void>) => void
  /** Drops the registration when the process scope closes, however it ended. */
  readonly unregister: () => void
  readonly onEvents: (events: ReadonlyArray<ExternalEvent>) => Effect.Effect<void, E>
  /** Terminal notification escapes (OSC 9/99/777) the CLI printed; they are removed from the lines it parses. */
  readonly onNotifications?: (found: ReadonlyArray<TerminalNotification>) => Effect.Effect<void>
}

/**
 * Spawns one CLI turn in the workspace and reads its newline-delimited JSON stdout. The process is spawned detached
 * (Effect's default on non-Windows), so `kill` takes the whole group down with it.
 */
export const runExternalProcess = <E>(
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  request: ProcessRequest<E>,
): Effect.Effect<
  { readonly exitCode: number | null; readonly signal: string | null; readonly stderr: string; readonly unhandledLines: number; readonly events: number },
  E | ExternalAgentFailure
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const stdin = request.protocol.stdin(request.prompt)
      const args = request.protocol.args({ prompt: request.prompt, sessionId: request.sessionId })
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(request.binary, [...request.extraArgs, ...args], {
            cwd: request.cwd,
            env: Object.fromEntries(Object.entries(request.environment).map(([name, value]) => [name, value ?? undefined])),
            stdin: stdin === null ? 'ignore' : 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            extendEnv: true,
            forceKillAfter: '1 second',
          }),
        )
        .pipe(
          Effect.mapError(
            error =>
              new ExternalAgentFailure({
                message: `could not start ${request.binary}: ${error.message}`,
                hint: `Install it and make sure "${request.binary}" is on PATH, or point the runtime at it with { binary: "/absolute/path" }.`,
              }),
          ),
        )
      request.register(Effect.ignore(handle.kill()))
      yield* Effect.addFinalizer(() => Effect.sync(request.unregister))
      if (stdin !== null) {
        yield* Stream.run(Stream.make(new TextEncoder().encode(stdin)), handle.stdin).pipe(
          Effect.catchIf(PlatformError.isPlatformError, error =>
            Effect.logWarning('the external agent closed its input before the prompt was written; reading what it produced', {
              error: error.message,
            }),
          ),
        )
      }
      const stderr = yield* Ref.make<ReadonlyArray<string>>([])
      const unhandled = yield* Ref.make(0)
      const seen = yield* Ref.make(0)
      const handleLine = (line: string) =>
        Effect.gen(function* () {
          const parsed = request.protocol.parseLine(line)
          if (parsed._tag === 'None') {
            yield* Ref.update(unhandled, count => count + 1)
            return
          }
          yield* Ref.update(seen, count => count + 1)
          yield* request.onEvents(parsed.value)
        })
      /** Text without notification escapes; a sequence split across chunks is held until it completes. */
      const withoutEscapes = (text: Stream.Stream<string, PlatformError.PlatformError>) => {
        const scanner = makeOscScanner()
        return text.pipe(
          Stream.mapEffect(chunk => {
            const result = scanner.push(chunk)
            const notify = request.onNotifications
            return result.notifications.length === 0 || notify === undefined
              ? Effect.succeed(result.text)
              : Effect.as(notify(result.notifications), result.text)
          }),
          Stream.concat(Stream.suspend(() => Stream.make(scanner.flush()))),
        )
      }
      const drain = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
        stream.pipe(
          Stream.decodeText(),
          withoutEscapes,
          Stream.splitLines,
          Stream.runForEach(handleLine),
          Effect.catchIf(PlatformError.isPlatformError, error =>
            Effect.logWarning('the external agent output could not be read; continuing with the exit code', { error: error.message }),
          ),
        )
      const collectStderr = handle.stderr.pipe(
        Stream.decodeText(),
        withoutEscapes,
        Stream.splitLines,
        Stream.runForEach(line => Ref.update(stderr, lines => [...lines, line].slice(-stderrLines))),
        Effect.catchIf(PlatformError.isPlatformError, error =>
          Effect.logDebug('the external agent stderr could not be drained; the exit code still decides the outcome', { error: error.message }),
        ),
      )
      const exited = handle.exitCode.pipe(
        Effect.map(exitCode => ({ exitCode: Number(exitCode), signal: null })),
        // A signal death (agent.interrupt killed the group) is an outcome, not a crash: the run decides what it means.
        Effect.catchIf(PlatformError.isPlatformError, error => Effect.succeed({ exitCode: null, signal: error.message })),
      )
      const [exit] = yield* Effect.all([exited, drain(handle.stdout), collectStderr], { concurrency: 'unbounded' })
      return {
        exitCode: exit.exitCode,
        signal: exit.signal,
        stderr: tail(yield* Ref.get(stderr)),
        unhandledLines: yield* Ref.get(unhandled),
        events: yield* Ref.get(seen),
      }
    }),
  ).pipe(Effect.withSpan('agent.external process', { attributes: { binary: request.binary } }))
