import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const maximumPid = 2 ** 31 - 1

/** Another process holds the recovery guard: a lock outcome, handled by asking again, never a broken program. */
export class LockBusy extends Schema.TaggedError<LockBusy>()('LockBusy', { message: Schema.String, hint: Schema.String }) {}

/** A lock directory whose `pid` file names no holder: the caller decides whether to remove it, so it must not be a defect. */
export class LockHolderCorrupt extends Schema.TaggedError<LockHolderCorrupt>()('LockHolderCorrupt', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** What one `ps` probe answered: a row for that pid, POSIX's "no such process", or something we cannot read. */
type ProbeVerdict = 'alive' | 'dead' | 'unknown'

/**
 * Read one captured `ps` answer. POSIX defines 0 for "a row matched the list" and 1 for "no process matched it", and
 * nothing for the rest: a usage error, a missing utility, a signal. A 1 that came with a diagnostic is unknown too,
 * because a `ps` without `-o pid=` support reports the unusable invocation exactly like an empty list.
 */
const classify = (status: number, output: string): ProbeVerdict => {
  if (status === 0) return /\d/.test(output) ? 'alive' : 'unknown'
  if (status === 1 && output.trim() === '') return 'dead'
  return 'unknown'
}

const probePid = Effect.fn('fleet.probePid')(function* (pid: number) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  // `ps`, not `kill -0`: kill reports a live process owned by another user as a failure too, which would reclaim a lock
  // its owner still holds. Invoked directly, and with its status and its output read apart, because a shell substitution
  // keeps neither: `test -n "$(ps …)"` turns every failure of the utility into "the holder is gone".
  const answer = yield* Effect.scoped(
    Effect.gen(function* () {
      const probe = yield* spawner.spawn(ChildProcess.make('ps', ['-p', String(pid), '-o', 'pid='], { stdin: 'ignore' }))
      const output = yield* probe.all.pipe(Stream.decodeText(), Stream.mkString)
      const status = yield* probe.exitCode

      return { status: Number(status), output }
    }),
  )

  return classify(answer.status, answer.output)
})

/**
 * The real liveness probe a caller hands to `acquireLock`: ask `ps` for the recorded pid. Only a definitive "no such
 * process" counts as dead. A pid the probe cannot ask about, or one whose answer this platform makes ambiguous, counts
 * as alive, because reclaiming a lock whose holder might still hold it is the one mistake a lock cannot undo.
 */
export const pidIsAlive = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > maximumPid) return Effect.succeed(false)
  return probePid(pid).pipe(
    Effect.map(verdict => verdict !== 'dead'),
    Effect.catch(() => Effect.succeed(true)),
  )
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
    if (!entered)
      return yield* new LockBusy({
        message: `Recovery guard ${guard} is busy or stale.`,
        hint: `Another process is recovering ${options.lock}. Wait for it to finish, or remove ${guard} after verifying the pid it names is gone.`,
      })
    const pidFile = path.join(options.lock, 'pid')
    const identity = `${options.pid}\n${options.token}`
    return yield* Effect.gen(function* () {
      if (yield* fs.exists(options.lock)) {
        const holder = yield* fs.readFileString(pidFile).pipe(Effect.catch(() => Effect.succeed('')))
        const match = /^(\d+)\n([^\n]+)$/.exec(holder)
        if (!match || Number(match[1]) < 1)
          return yield* new LockHolderCorrupt({
            message: `Lock holder in ${pidFile} is incomplete.`,
            hint: `Read ${pidFile} and the pid it names: if that process is gone, remove ${options.lock} and retry.`,
          })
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
        if (!enteredRelease)
          return yield* new LockBusy({
            message: `Recovery guard ${guard} is busy or stale.`,
            hint: `Retry the release of ${options.lock} after verifying the owner named in ${guard}'s lock.`,
          })
        yield* Effect.gen(function* () {
          const holder = yield* fs.readFileString(pidFile).pipe(Effect.catch(() => Effect.succeed('')))
          if (holder === identity) yield* fs.remove(options.lock, { recursive: true })
        }).pipe(Effect.ensuring(fs.remove(guard, { recursive: true }).pipe(Effect.ignore)))
      })
      return { release }
    }).pipe(Effect.ensuring(fs.remove(guard, { recursive: true }).pipe(Effect.ignore)))
  })
