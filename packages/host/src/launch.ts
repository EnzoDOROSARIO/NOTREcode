import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Option, Schema } from 'effect'

/**
 * Starting one program on the person's machine, as an editor or a terminal app opens: an absolute program and its
 * arguments as an array, never a shell line, detached with its output ignored, and the exit waited on for at most
 * `timeoutMillis`. A GUI launcher either exits quickly (`open`, VS Code's `code -g`) or holds the terminal until its
 * window closes (a JetBrains launcher, `/usr/bin/open`), so a command still running when the wait ends counts as
 * started, and only a program that will not start, or exits with a failure, is a `LaunchFailure`. Each caller words the
 * failure for its own subject (`host-open` for an editor, the terminal for its app).
 */
export class LaunchFailure extends Schema.TaggedError<LaunchFailure>()('LaunchFailure', {
  program: Schema.String,
  /** `start` when it never ran, `exit` when it ran and failed; `detail` says what happened. */
  reason: Schema.Literals(['start', 'exit']),
  detail: Schema.String,
  /** What the person does instead: a caller may word its own, and none is left without one. */
  hint: Schema.String,
}) {}

export interface LaunchOptions {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly program: string
  readonly args: ReadonlyArray<string>
  readonly timeoutMillis: number
}

/** Spawns the program detached, unrefed so it outlives this scope, then waits for its exit as described above. */
export const launch: (options: LaunchOptions) => Effect.Effect<void, LaunchFailure> = options => {
  const hint = 'Open it yourself from a terminal on this machine, or check that the program still starts there.'
  const failed = (reason: 'start' | 'exit', detail: string) => new LaunchFailure({ program: options.program, reason, detail, hint })
  return Effect.scoped(
    Effect.gen(function* () {
      const command = ChildProcess.make(options.program, [...options.args], {
        detached: true,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      })
      const handle = yield* options.spawner.spawn(command).pipe(Effect.mapError(error => failed('start', error.message)))
      yield* handle.unref.pipe(Effect.mapError(error => failed('start', error.message)))
      const exit = yield* handle.exitCode.pipe(
        Effect.timeoutOption(Duration.millis(options.timeoutMillis)),
        Effect.mapError(error => failed('start', error.message)),
      )
      if (Option.isNone(exit)) return
      if (exit.value !== 0) return yield* failed('exit', String(exit.value))
    }),
  )
}
