import { Deferred, Effect, Fiber, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** The repository root, from this file's location (acceptance/test/support). */
export const repoRoot = Effect.gen(function* () {
  const path = yield* Path.Path
  return path.resolve(import.meta.dirname, '..', '..', '..')
})

export interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface RunOptions {
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
}

/** Runs a command to completion and collects both streams; the environment extends this process's (PATH, jj, node). */
export const run = (command: string, args: ReadonlyArray<string>, options: RunOptions) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make(command, [...args], { cwd: options.cwd, env: { ...options.env }, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Ran
      }),
    )
  })

/** Fails with the command's output when it did not exit 0, so a failing step says why. */
export const succeeded = (ran: Ran, what: string) =>
  ran.exitCode === 0 ? Effect.succeed(ran) : Effect.fail(new Error(`${what} exited ${ran.exitCode}\nstdout:\n${ran.stdout}\nstderr:\n${ran.stderr}`))

export interface LongRunning {
  /** Every stdout line so far, in order. */
  readonly lines: Effect.Effect<ReadonlyArray<string>>
  /** Waits for the `occurrence`-th (default first) stdout or stderr line matching `pattern`, counting lines already seen. */
  readonly waitFor: (pattern: RegExp, occurrence?: number) => Effect.Effect<string>
  readonly stderr: Effect.Effect<string>
  /** Sends `signal` to the process and returns at once. */
  readonly kill: (signal: 'SIGKILL' | 'SIGTERM') => Effect.Effect<void>
  readonly exitCode: Effect.Effect<number>
}

/**
 * Starts a process that stays up (a server, a worker, a turn to kill). Its output is read line by line so a test waits
 * on what the process printed — a ready line, a tool call — instead of on time. The scope kills it.
 */
export const spawnLongRunning = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions,
): Effect.Effect<LongRunning, unknown, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(command, [...args], { cwd: options.cwd, env: { ...options.env }, extendEnv: true, killSignal: 'SIGKILL' }),
    )
    const out: Array<string> = []
    const err: Array<string> = []
    const waiters: Array<{ readonly pattern: RegExp; readonly occurrence: number; readonly found: Deferred.Deferred<string> }> = []
    const count = (pattern: RegExp) => [...out, ...err].filter(line => pattern.test(line)).length
    const seen = (line: string) =>
      Effect.suspend(() =>
        Effect.forEach(
          waiters.filter(waiter => waiter.pattern.test(line) && count(waiter.pattern) >= waiter.occurrence),
          waiter => Deferred.succeed(waiter.found, line),
          { discard: true },
        ),
      )
    const follow = (stream: Stream.Stream<Uint8Array, unknown>, into: Array<string>) =>
      stream.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach(line =>
          Effect.andThen(
            Effect.sync(() => into.push(line)),
            seen(line),
          ),
        ),
        Effect.ignore,
      )
    yield* Effect.forkScoped(Effect.all([follow(child.stdout, out), follow(child.stderr, err)], { concurrency: 'unbounded' }))
    // A signal-killed process has no exit code; it reports -1. Not joined with the readers: a grandchild that inherited
    // a pipe could keep it open after the process died.
    const exited = yield* Effect.forkScoped(
      child.exitCode.pipe(
        Effect.map(Number),
        Effect.orElseSucceed(() => -1),
      ),
    )
    return {
      lines: Effect.sync(() => [...out]),
      stderr: Effect.sync(() => err.join('\n')),
      waitFor: (pattern, occurrence = 1) =>
        Effect.gen(function* () {
          const already = [...out, ...err].filter(line => pattern.test(line))[occurrence - 1]
          if (already !== undefined) return already
          const found = yield* Deferred.make<string>()
          waiters.push({ pattern, occurrence, found })
          // Exiting before the line appears is a failure with the transcript, not a hang until the test timeout.
          const exit = Effect.flatMap(Fiber.join(exited), code =>
            Effect.die(new Error(`${command} exited ${code} before printing ${pattern}\nstdout:\n${out.join('\n')}\nstderr:\n${err.join('\n')}`)),
          )
          return yield* Effect.raceFirst(Deferred.await(found), exit)
        }),
      // Sends the signal and returns: the handle's own kill waits for the process's pipes to close, which an orphaned
      // grandchild (a shell the killed process started) can hold open.
      kill: signal => Effect.sync(() => globalThis.process.kill(Number(child.pid), signal)),
      exitCode: Fiber.join(exited),
    }
  })
