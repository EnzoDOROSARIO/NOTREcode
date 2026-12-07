import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Kernel, type InvokeError } from '@maocode/kernel'
import { makeOscScanner, type TerminalNotification } from '@maocode/inbox/osc'
import { shellEnvironment } from '@maocode/tools-core/contracts'
import { Secrets } from '@maocode/runtime-contracts/secrets'
import { Effect, Option, PlatformError, Redacted, Ref, Stream } from 'effect'
import { ExternalAgentFailure, type ExternalEvent, type ExternalImage, type ExternalProtocol, type McpGatewayServer } from '@maocode/agent-runtime-contracts'
import { terminalEvents } from './protocol-commandcode.ts'

/** stderr kept for the run's reason line: enough for the CLI's own error, never the whole transcript. */
const stderrLines = 20

const tail = (lines: ReadonlyArray<string>) => lines.slice(-stderrLines).join('\n')

/** A CLI this runtime started: how to stop it, and its process id on this machine. */
export interface StartedCli {
  readonly kill: Effect.Effect<void>
  readonly pid: number | null
}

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
  /** The model the runtime asks for; the CLI's own default when null. */
  readonly model: string | null
  /** The directory the CLI writes its report to (`protocol.report.flag`), or null when it reports nothing. */
  readonly exportDir: string | null
  /** The thread's approval mode lets tools run unasked; see `ExternalProtocolArgs.fullAccess`. */
  readonly fullAccess: boolean
  /** maocode's MCP server for this CLI (`ExternalProtocolArgs.mcpGateway`); only a turn on this machine is handed one. */
  readonly mcpGateway?: McpGatewayServer | undefined
  /** The pictures a protocol with `images` receives; only a turn on this machine has them written to its workspace. */
  readonly images?: ReadonlyArray<ExternalImage> | undefined
  /** Registers the way to stop the CLI and its process id (null when it runs on another machine), before it can produce output. */
  readonly register: (started: StartedCli) => void
  /** Drops the registration when the process scope closes, however it ended. */
  readonly unregister: () => void
  readonly onEvents: (events: ReadonlyArray<ExternalEvent>) => Effect.Effect<void, E>
  /** Terminal notification escapes (OSC 9/99/777) the CLI printed; they are removed from the lines it parses. */
  readonly onNotifications?: (found: ReadonlyArray<TerminalNotification>) => Effect.Effect<void>
}

/**
 * A runtime whose shell environment cannot be read must not run the CLI with an environment nobody described. The hint
 * names the plugin that answers it, so the caller can fix the profile instead of guessing.
 */
const environmentUnresolved = (error: InvokeError) =>
  new ExternalAgentFailure({
    message: `the environment for the CLI could not be read from shell.environment (${error._tag})`,
    hint: 'Load the tools-core plugin in this runtime: it provides shell.environment, which names the environment a CLI turn starts from.',
  })

const secretPrefix = 'secret:'

/**
 * The account's profile variables, with every `secret:ALIAS` reference resolved here, at spawn: the value exists in this
 * child's environment only, never in the lease, the run's journal, a span, a thread message or a worker's copy of the
 * request (which carries the reference). A reference that cannot be resolved fails the turn instead of starting a CLI
 * with no credential.
 */
const resolveProfile = (environment: Readonly<Record<string, string | null>>) =>
  Effect.gen(function* () {
    const resolved: Record<string, string | undefined> = {}
    const secrets = yield* Effect.serviceOption(Secrets)
    for (const [name, value] of Object.entries(environment)) {
      if (value === null || !value.startsWith(secretPrefix)) {
        resolved[name] = value ?? undefined
        continue
      }
      if (Option.isNone(secrets))
        return yield* new ExternalAgentFailure({
          message: `${name} names ${value}, and no Secrets service is loaded to resolve it`,
          hint: 'Load a profile that provides Secrets (the runtime provides one at boot): a variable holding a reference cannot be passed to a CLI as it is.',
        })
      const found = yield* secrets.value.resolve(value).pipe(Effect.mapError(error => new ExternalAgentFailure({ message: error.message, hint: error.hint })))
      resolved[name] = Redacted.value(found)
    }
    return resolved
  })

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
      const images = request.images ?? []
      const stdin = request.protocol.stdin(request.prompt, images)
      const args = request.protocol.args({
        prompt: request.prompt,
        sessionId: request.sessionId,
        fullAccess: request.fullAccess,
        model: request.model,
        exportDir: request.exportDir,
        mcpGateway: request.mcpGateway ?? null,
        images,
      })
      // The account's profile variables select its CLI session; the base is the calling thread's terminal environment, so
      // a shared server runs this CLI with the terminal that started the turn, not with its own allowlist alone. The lease
      // is applied last, so a credential in that terminal (or in this process's own environment) can never outrank the one
      // the account names.
      const terminal = yield* Effect.gen(function* () {
        const kernel = yield* Effect.serviceOption(Kernel)
        if (Option.isNone(kernel)) return undefined
        if (Option.isNone(yield* Effect.option(kernel.value.operation(shellEnvironment.id)))) return undefined
        return (yield* kernel.value.invoke(shellEnvironment, {}).pipe(Effect.mapError(environmentUnresolved))).env
      })
      const profile = yield* resolveProfile(request.environment)
      const environment = terminal === undefined ? profile : { ...terminal, ...profile }
      const handle = yield* spawner
        .spawn(
          ChildProcess.make(request.binary, [...request.extraArgs, ...args], {
            cwd: request.cwd,
            // PWD too: a CLI that reads PWD instead of its own cwd (opencode does) would otherwise start in the terminal's
            // directory. No account profile names it: a profile selects a login, never a directory.
            env: { ...environment, PWD: request.cwd },
            stdin: stdin === null ? 'ignore' : 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            extendEnv: terminal === undefined,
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
      request.register({ kill: Effect.ignore(handle.kill()), pid: handle.pid })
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
      /** The event that closes this protocol's turn (`terminalEvents`), or undefined for one whose stream has no such line. */
      const closing = terminalEvents.get(request.protocol.id)
      const answered = yield* Ref.make(false)
      const handleLine = (line: string) =>
        Effect.gen(function* () {
          const parsed = request.protocol.parseLine(line)
          if (parsed._tag === 'None') {
            yield* Ref.update(unhandled, count => count + 1)
            return
          }
          yield* Ref.update(seen, count => count + 1)
          if (closing !== undefined && parsed.value.some(event => event._tag === closing)) yield* Ref.set(answered, true)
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
      const unhandledLines = yield* Ref.get(unhandled)
      const events = yield* Ref.get(seen)
      // A CLI that reports its whole turn on one final line produces no answer when that line never arrives: a run that
      // exits cleanly after only frames (or after text this protocol cannot read) is a failure with the way out, not a
      // turn that completed with nothing.
      if (closing !== undefined && exit.signal === null && exit.exitCode === 0 && !(yield* Ref.get(answered)))
        return yield* new ExternalAgentFailure({
          message: `the ${request.protocol.id} stream ended without its ${closing} line, so this turn has no answer: ${unhandledLines} line(s) were not in this protocol's shape and ${events} were (${request.binary} -p <prompt> --output-format json)`,
          hint: `Check that the installed ${request.binary} supports \`-p --output-format json\` (npm i -g command-code@latest installs the release this runtime was written against), then retry agent.run.`,
        })
      return {
        exitCode: exit.exitCode,
        signal: exit.signal,
        stderr: tail(yield* Ref.get(stderr)),
        unhandledLines,
        events,
      }
    }),
  ).pipe(Effect.withSpan('agent external process', { attributes: { binary: request.binary } }))
