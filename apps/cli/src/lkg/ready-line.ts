import { Duration, Effect, Fiber, Option, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Starts a long-running command, waits for the first stdout line matching `ready`, then stops it (closing the scope kills
 * the child). `ready` is `None` when the child exited or `timeout` passed first; `stderr` holds what it printed by then.
 */
export const untilReadyLine = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly ready: RegExp
  readonly timeout?: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make(options.command, [...options.args], { cwd: options.cwd, env: { ...options.env }, extendEnv: true, stdin: 'ignore' }),
      )
      const stderr = yield* Effect.forkScoped(Stream.mkString(Stream.decodeText(child.stderr)))
      const ready = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter(line => options.ready.test(line)),
        Stream.runHead,
        Effect.timeoutOption(options.timeout ?? '60 seconds'),
        Effect.map(Option.flatten),
      )
      // Ready: the server is still up, so its stderr never ends; report it only when the child is gone.
      if (Option.isSome(ready)) return { ready, stderr: '' }
      const printed = yield* Fiber.join(stderr).pipe(
        Effect.timeoutOption('5 seconds'),
        Effect.map(Option.getOrElse(() => 'timed out before printing its address')),
      )
      return { ready, stderr: printed }
    }),
  ).pipe(Effect.catch(error => Effect.succeed({ ready: Option.none<string>(), stderr: String(error) })))
