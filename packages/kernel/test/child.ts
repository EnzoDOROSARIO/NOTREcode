import { Cause, Effect, type PlatformError, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** A child process a test owns: what it wrote on both streams and how it exited. */
export interface ChildRun {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: ChildProcessSpawner.ExitCode
}

export interface ChildOptions {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly env?: Record<string, string>
  /**
   * `SIGKILL` for a child that would otherwise outlive its test: a dev server or an MCP session whose stdin never closes
   * ignores `SIGTERM`, and the test would wait for it.
   */
  readonly killSignal?: ChildProcess.Signal
}

/**
 * Runs `command` to completion and collects both streams concurrently, so neither pipe stalls the child. The caller
 * provides the platform's spawner: a test that spawns a process cannot be portable anywhere else.
 */
export const runChild = (options: ChildOptions): Effect.Effect<ChildRun, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(options.command, [...options.args], {
            cwd: options.cwd,
            env: options.env,
            extendEnv: true,
            killSignal: options.killSignal,
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    )
  })

/** A scratch repository's author, so `jj` never reads the machine's own identity. */
export const jjIdentity: Record<string, string> = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

/**
 * Runs `jj` in `cwd` and returns its stdout, dying with its stderr when it fails: a test that sets up a repository
 * asserts on the repository, not on `jj`'s exit code.
 */
export const jj = (options: {
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string>
}): Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.flatMap(runChild({ command: 'jj', args: options.args, cwd: options.cwd, env: { ...jjIdentity, ...options.env } }), run =>
    run.exitCode === 0 ? Effect.succeed(run.stdout) : Effect.die(new Error(`jj ${options.args.join(' ')} failed in ${options.cwd}: ${run.stderr}`)),
  )

/**
 * One unary operation over a server's HTTP door (`POST /invoke/<id>`), as the page's own connection calls it: the body
 * on success, a defect naming the operation and the status otherwise.
 */
export const invokeOperation = (options: {
  readonly server: string
  readonly token: string
  readonly operation: string
  readonly input: unknown
}): Effect.Effect<string, Cause.UnknownError> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))
    return body
  })
