import * as NodeServices from '@effect/platform-node/NodeServices'
import { Cause, ConfigProvider, Console, Effect, Layer, Path, Runtime, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { program as landerProgram } from '../src/lander-main.ts'

interface CallOptions {
  readonly args: ReadonlyArray<string>
  readonly env?: Record<string, string>
  /** Where the processes it starts begin when they name no folder. A relative path it reads itself is still this process's. */
  readonly cwd?: string
}

const spawnIn = (cwd: string) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.map(ChildProcessSpawner.ChildProcessSpawner, spawner =>
      ChildProcessSpawner.make(command =>
        spawner.spawn(command._tag === 'StandardCommand' && command.options.cwd === undefined ? ChildProcess.setCwd(command, cwd) : command),
      ),
    ),
  )

/**
 * Runs a command file's exported program in this process and answers what a fresh Node start prints and exits with.
 * `tooling/land-queue/test/warm-lander.ts` holds the same few lines: no root may import another's test file, and a package
 * dependency for them would change the lockfile.
 */
const callProgram = Effect.fnUntraced(function* (program: Effect.Effect<unknown, unknown, NodeServices.NodeServices>, options: CallOptions) {
  const said = { stdout: '', stderr: '' }
  const console: Console.Console = Object.assign(Object.create(globalThis.console), {
    log: (...parts: ReadonlyArray<unknown>) => {
      said.stdout += `${parts.join(' ')}\n`
    },
    error: (...parts: ReadonlyArray<unknown>) => {
      said.stderr += `${parts.join(' ')}\n`
    },
  })
  const services = options.cwd === undefined ? NodeServices.layer : Layer.provideMerge(spawnIn(options.cwd), NodeServices.layer)
  const exit = yield* program.pipe(
    // What `NodeRuntime.runMain` does with a failure.
    Effect.tapCause(cause => (Runtime.getErrorReported(Cause.squash(cause)) ? Effect.logError(cause) : Effect.void)),
    Effect.provide(Layer.merge(services, Stdio.layerTest({ args: Effect.succeed(options.args) }))),
    Effect.provideService(Console.Console, console),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: options.env ?? {} })),
    Effect.exit,
  )
  const code = yield* Effect.callback<number>(resume => Runtime.defaultTeardown(exit, value => resume(Effect.succeed(value))))

  return { ...said, code }
})

/**
 * `node lander-main.ts <args>` without the Node start, for a test that asks it several times. A command that looks for
 * files relative to its folder needs `startLander`: `clean-checkout`, `record-answer`, `rebase-resolve`, `select-files`, and
 * those that keep only the reds whose test file exists (`failing-ids`, `triage-rerun`, `kr-reds`, `kr-for-main`, `kr-rerun`).
 */
export const callLander = (args: ReadonlyArray<string>, options: Omit<CallOptions, 'args'> = {}) => callProgram(landerProgram, { ...options, args })

/** `node lander-main.ts <args>` as land-git.sh runs it. */
export const startLander = Effect.fn(function* (args: ReadonlyArray<string>, options: { readonly cwd: string }) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const main = path.join(import.meta.dirname, '..', 'src', 'lander-main.ts')
  const child = yield* spawner.spawn(ChildProcess.make('node', [main, ...args], { stdin: 'ignore', cwd: options.cwd }))
  const [stdout, stderr, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
    { concurrency: 'unbounded' },
  )

  return { stdout, stderr, code: Number(code) }
}, Effect.scoped)
