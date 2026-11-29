import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const maximumPid = 2 ** 31 - 1

const probePid = Effect.fn('fleet.probePid')(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  // `ps`, not `kill -0`: kill reports a live process owned by another user as a failure too, which would reclaim a lock
  // its owner still holds.
  const code = yield* spawner.exitCode(ChildProcess.make('sh', ['-c', 'test -n "$(ps -p "$1" -o pid=)"', 'sh', String(pid)], { stdin: 'ignore' }))
  return Number(code) === 0
})

/**
 * The real liveness probe a caller hands to `acquireLock`: ask `ps` for the recorded pid. A pid the probe cannot ask about
 * counts as alive, because reclaiming a lock whose holder might still hold it is the one mistake a lock cannot undo.
 */
export const pidIsAlive = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > maximumPid) return Effect.succeed(false)
  return probePid(pid).pipe(Effect.catch(() => Effect.succeed(true)))
}

export const acquireLock = <Requirements>(options: {
  lock: string
  pid: number
  token: string
  isAlive: (pid: number) => Effect.Effect<boolean, never, Requirements>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const guard = `${options.lock}.recovery`
    const entered = yield* fs.makeDirectory(guard).pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    )
    if (!entered) return yield* Effect.fail(new Error(`Recovery guard ${guard} is busy or stale; verify its owner before removing it`))
    const pidFile = path.join(options.lock, 'pid')
    const identity = `${options.pid}\n${options.token}`
    return yield* Effect.gen(function* () {
      if (yield* fs.exists(options.lock)) {
        const holder = yield* fs.readFileString(pidFile).pipe(Effect.catch(() => Effect.succeed('')))
        const match = /^(\d+)\n([^\n]+)$/.exec(holder)
        if (!match || Number(match[1]) < 1)
          return yield* Effect.fail(new Error(`Lock holder in ${pidFile} is incomplete; verify the owner before removing the lock`))
        if (yield* options.isAlive(Number(match[1]))) return null
        if ((yield* fs.readFileString(pidFile)) !== holder) return null
        yield* fs.remove(options.lock, { recursive: true })
      }
      yield* fs.makeDirectory(options.lock)
      yield* fs.writeFileString(pidFile, identity)
      const release = Effect.gen(function* () {
        const enteredRelease = yield* fs.makeDirectory(guard).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
        if (!enteredRelease) return yield* Effect.fail(new Error(`Recovery guard ${guard} is busy or stale; retry release after verifying its owner`))
        yield* Effect.gen(function* () {
          const holder = yield* fs.readFileString(pidFile).pipe(Effect.catch(() => Effect.succeed('')))
          if (holder === identity) yield* fs.remove(options.lock, { recursive: true })
        }).pipe(Effect.ensuring(fs.remove(guard, { recursive: true }).pipe(Effect.ignore)))
      })
      return { release }
    }).pipe(Effect.ensuring(fs.remove(guard, { recursive: true }).pipe(Effect.ignore)))
  })
