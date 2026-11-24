import { NodeServices } from '@effect/platform-node'
import { Cause, ConfigProvider, Effect, Exit, FileSystem, Layer, Option, Path, Queue, type Scope, Stdio, Stream, Terminal } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runCli, runMain } from '../src/cli.ts'
import { cliErrors, type CliFailure } from '../src/errors.ts'
import { bufferedOutput } from '../src/output.ts'

export interface Scratch {
  readonly root: string
  readonly home: string
  readonly project: string
  readonly file: (name: string) => string
  readonly write: (name: string, text: string) => Effect.Effect<void, unknown>
  readonly writeFile: (path: string, text: string) => Effect.Effect<void, unknown>
  readonly read: (name: string) => Effect.Effect<string, unknown>
}

/** A fresh installation home and project directory, both temporary; the caller scopes it. */
export const scratch: Effect.Effect<Scratch, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-cli-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  return {
    root,
    home,
    project,
    file: name => path.join(project, name),
    write: (name, text) => fs.writeFileString(path.join(project, name), text),
    writeFile: (target, text) => fs.writeFileString(target, text),
    read: name => fs.readFileString(path.join(project, name)),
  }
})

export interface CliRunOptions {
  readonly home: string
  readonly project: string
  readonly args: ReadonlyArray<string>
  /** Extra environment variables (e.g. `MAOCODE_SCRIPTED_MODEL`). */
  readonly env?: Readonly<Record<string, string>>
  /** Text on stdin (`-p` prompts, `ops run … -`). Stdin is never a terminal here. */
  readonly stdin?: string
  /** Lines the REPL reads (a line-mode terminal); the input ends after the last one. */
  readonly lines?: ReadonlyArray<string>
}

export interface CliResult {
  /** Everything the command wrote, stdout and stderr in order (tests provide the output service, not the process streams). */
  readonly output: string
  readonly stdout: string
  readonly stderr: string
  /** The rendered failure, when the command failed (parse errors included). */
  readonly failure: CliFailure | undefined
  readonly success: boolean
  /** What the process would exit with. */
  readonly exitCode: number
}

/** A line-mode terminal fed from a list: `readLine` returns each line, then fails like a closed stdin. */
const scriptedTerminal = (lines: ReadonlyArray<string>) =>
  Layer.effect(
    Terminal.Terminal,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<string, Terminal.QuitError>()
      for (const line of lines) yield* Queue.offer(queue, line)
      yield* Queue.fail(queue, new Terminal.QuitError({}))
      return Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Queue.take(queue),
        display: () => Effect.void,
      })
    }),
  )

const environment = (options: CliRunOptions) =>
  Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          HOME: options.home,
          MAOCODE_HOME: options.home,
          MAOCODE_PROJECT: options.project,
          ...options.env,
        },
      }),
    ),
    Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(options.stdin ?? '')), stdinIsTerminal: Effect.succeed(false) }),
    scriptedTerminal(options.lines ?? []),
  )

/** Drives the real CLI in-process: the same `runMain` the binary uses, with a temp home and a buffered output. */
export const runCliIn = (options: CliRunOptions): Effect.Effect<CliResult> =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const layer = Layer.mergeAll(buffered.layer, environment(options))
    // A defect or an interruption is a failure too: the binary exits non-zero for both.
    const failure = yield* Effect.exit(runCli(options.args)).pipe(
      Effect.map(exit =>
        Exit.isSuccess(exit)
          ? undefined
          : Option.getOrElse(Option.map(Cause.findErrorOption(exit.cause), cliErrors.renderError), () =>
              cliErrors.failure(
                Cause.pretty(exit.cause),
                'unexpected: a defect or an interruption',
                Cause.hasInterruptsOnly(exit.cause) ? 'cancelled' : 'operation_failed',
              ),
            ),
      ),
      Effect.provide(layer),
    )
    const exitCode = failure === undefined ? 0 : cliErrors.exitCodeOf(failure)
    return {
      output: yield* buffered.text,
      stdout: yield* buffered.stdout,
      stderr: yield* buffered.stderr,
      failure,
      success: failure === undefined,
      exitCode,
    }
  })

/** Like `runCliIn`, but through `runMain`: the rendered error (envelope or `error:`/`hint:`) and the exit code. */
export const runMainIn = (options: CliRunOptions) =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const exitCode = yield* runMain(options.args).pipe(Effect.provide(Layer.mergeAll(buffered.layer, environment(options))))
    return { exitCode, stdout: yield* buffered.stdout, stderr: yield* buffered.stderr, output: yield* buffered.text }
  })
