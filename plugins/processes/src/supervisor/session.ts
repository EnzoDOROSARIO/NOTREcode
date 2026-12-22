import { LaunchPriority } from '@notrecode/host'
import { Duration, Effect, Fiber, FileSystem, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { RestartPolicy } from '../contracts.ts'

const encoder = new TextEncoder()

export type RestartDecision = { readonly _tag: 'Restart' } | { readonly _tag: 'Finish'; readonly status: 'exited' | 'failed' | 'lost'; readonly note: string }

/**
 * Whether the supervisor starts the command again after an exit. Pure, so the policy has one tested definition and
 * the daemon only acts on the decision. `restarts` is how many automatic restarts already happened for this run.
 */
export const decideRestart = (input: {
  readonly restart: RestartPolicy
  readonly exitCode: number | null
  readonly restarts: number
  readonly gaveUpNote: string
}): RestartDecision => {
  const { restart, exitCode, restarts } = input
  const restartable = restart.policy === 'always' || (restart.policy === 'on-failure' && exitCode !== 0)
  if (restartable && restarts < restart.maxRestarts) return { _tag: 'Restart' }
  if (exitCode === null) return { _tag: 'Finish', status: 'lost', note: restartable ? input.gaveUpNote : 'Ended by a signal.' }
  const status = exitCode === 0 ? 'exited' : 'failed'
  if (exitCode === 0) return { _tag: 'Finish', status, note: 'Exited with code 0.' }
  return { _tag: 'Finish', status, note: restartable ? input.gaveUpNote : `Exited with code ${exitCode}.` }
}

export interface Session {
  readonly command: string
  readonly cwd: string
  /**
   * The niceness this process starts at, and every process it starts with it (`LaunchPriority`), or null for the
   * supervisor's own priority. A thread-owned process runs at `processPriority` so a dev server an agent started yields
   * to the owner's editor.
   */
  readonly priority: number | null
  readonly env: Readonly<Record<string, string>>
  /** Absolute log path; output is appended, so a restart keeps the earlier run's output above the new header. */
  readonly log: string
  /** One line appended before the first byte of output, saying when this run started and under which name. */
  readonly header: string
  readonly onSpawned: (pid: number) => Effect.Effect<void, unknown>
  /** How long to wait for the output pipe to close after the child exited; a surviving grandchild can hold it. */
  readonly flushMs: number
}

/**
 * Runs one process to its exit inside a scope: the child is detached (its own process group), its stdout and stderr are
 * appended to the log, and closing the scope terminates the whole group. The supervisor never sees the child's output
 * in memory; the file is the source `processes.logs` and `processes.follow` read.
 */
export const runSession = (session: Session) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const log = yield* fs.open(session.log, { flag: 'a' })
      yield* log.writeAll(encoder.encode(session.header))
      const handle = yield* spawner.spawn(
        yield* LaunchPriority.launchScript({
          priority: session.priority,
          script: session.command,
          options: {
            cwd: session.cwd,
            env: session.env,
            extendEnv: true,
            detached: true,
            stdin: 'ignore',
            forceKillAfter: '2 seconds',
          },
        }),
      )
      yield* session.onSpawned(Number(handle.pid))
      const pump = yield* Stream.runForEach(handle.all, chunk => log.writeAll(chunk)).pipe(Effect.forkScoped)
      const exitCode = yield* handle.exitCode
      // A grandchild that inherited the pipe (`pnpm dev` leaves vite holding it) would keep the pump open forever; the
      // scope's group termination closes it right after.
      yield* Fiber.await(pump).pipe(Effect.timeoutOption(Duration.millis(session.flushMs)))

      return Number(exitCode)
    }),
  )
