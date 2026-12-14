import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Option } from 'effect'

/**
 * The consumer's detach seam (2026-12-14): what a turn starts or reads may never be waited on past its window. The stall
 * of that morning was both at once — `tick` spawned main-check through a `capture` that read the shell to EOF and to its
 * exit, while the shell stayed alive as the parent of the `nohup`ed hook, so every restarted consumer hung on its first
 * turn, before composition, with both lanes idle and no ledger row.
 */

/**
 * Starts a hook from the fleet folder and returns at once: its output goes to its own log, its exit is never waited on.
 * Unref'ed, the hook is no longer owned by the caller's scope, so it outlives the consumer that started it, as `nohup` meant.
 */
export const backgroundHook = (input: { readonly fleet: string; readonly command: string; readonly logName: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            'bash',
            ['-c', '(cd "$1" && nohup bash -c "$2" >>"$3" 2>&1 </dev/null &)', 'landq-hook', input.fleet, input.command, input.logName],
            {
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'ignore',
              extendEnv: true,
            },
          ),
        )
        yield* handle.unref
      }),
    )
  }).pipe(Effect.ignore)

/** A read the consumer's turn may not wait on forever: none once it passes `seconds` (a stuck host or ssh). */
export const readWithin = <A, E>(input: { readonly seconds: number; readonly effect: Effect.Effect<A, E> }): Effect.Effect<Option.Option<A>, E> =>
  Effect.timeoutOption(input.effect, Duration.seconds(input.seconds))
