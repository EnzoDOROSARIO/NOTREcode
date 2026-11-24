import { NodeServices } from '@effect/platform-node'
import { Cause, ConfigProvider, Effect, Exit, FileSystem, Layer, Path, type Scope } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runCli } from '../src/cli.ts'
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
}

export interface CliResult {
  /** Everything the command wrote, stdout and stderr in order (tests provide the output service, not the process streams). */
  readonly output: string
  /** The rendered failure, when the handler failed. A parse error is a `CliError` and leaves this undefined. */
  readonly failure: CliFailure | undefined
  readonly success: boolean
}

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
  )

/** Drives the real CLI in-process: the same `Command.runWith` the binary uses, with a temp home and a buffered output. */
export const runCliIn = (options: CliRunOptions): Effect.Effect<CliResult> =>
  Effect.gen(function* () {
    const buffered = yield* bufferedOutput
    const exit = yield* Effect.exit(runCli(options.args).pipe(Effect.provide(Layer.mergeAll(environment(options), buffered.layer))))
    const output = yield* buffered.text
    if (Exit.isSuccess(exit)) return { output, failure: undefined, success: true }
    const error = Cause.squash(exit.cause)
    return { output, failure: cliErrors.isCliFailure(error) ? error : undefined, success: false }
  })
