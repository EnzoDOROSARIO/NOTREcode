import { Host } from '@notrecode/host/host'
import { Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The processes a test run left working inside its own temporary root (`run-root.ts`), and the only code here that ends one.
 *
 * The leak report reads command lines, so it only knows a process that names a test home. What it could not see stayed for
 * days on the fleet (found 2026-12-24): the 1Password daemon a real `op whoami` starts, a shell waiting on a FIFO nobody
 * opens any more, node children of a cut test. None of them watches its test run, and most are not ours to teach. Their
 * working folder tells whose they are: the root is this run's alone, so what still works in it once the run is over has
 * nobody left to serve.
 */

interface RunProcess {
  readonly pid: number
  readonly name: string
  /** Its working folder: the first part below the run's root is the temporary home of the test that started it. */
  readonly folder: string
}

/** How long a process has between SIGTERM and SIGKILL. A run cut by a signal has 1.5 s for everything. */
const grace = '700 millis'

export class RunProcesses {
  /** The processes whose working folder is `root` or below it, never this one. Empty where the system cannot tell. */
  static readonly within = Effect.fn('test run processes within')(function* (root: string) {
    const host = yield* Host
    const inside = (cwd: string) => cwd === root || cwd.startsWith(`${root}/`)
    const found = host.platform === 'linux' ? yield* fromProc(inside) : host.platform === 'darwin' ? yield* fromLsof(inside) : []

    return found.filter(entry => entry.pid !== host.pid)
  })

  /** Ends them, SIGTERM first, and answers which there were. */
  static readonly end = Effect.fn('test run processes end')(function* (root: string) {
    const host = yield* Host
    const signalAll = (processes: ReadonlyArray<RunProcess>, signal: 'SIGTERM' | 'SIGKILL') =>
      Effect.forEach(processes, ({ pid }) => host.signal({ pid, signal }).pipe(Effect.ignore), { discard: true })
    const left = yield* RunProcesses.within(root)
    if (left.length === 0) return left
    yield* signalAll(left, 'SIGTERM')
    const alive = Effect.map(
      Effect.forEach(left, ({ pid }) => host.isAlive(pid)),
      states => states.some(Boolean),
    )
    yield* alive.pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: some => some }), Effect.timeout(grace), Effect.ignore)
    // Read again: a pid that ended may be somebody else's by now, and one that is ending may have started another.
    yield* signalAll(yield* RunProcesses.within(root), 'SIGKILL')

    return left
  })
}

/** Linux names a removed working folder `<path> (deleted)`, which still starts with the root. */
const fromProc = Effect.fnUntraced(function* (inside: (cwd: string) => boolean) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pids = (yield* fs.readDirectory('/proc').pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(name => /^\d+$/u.test(name))
  const found = yield* Effect.forEach(
    pids,
    pid =>
      Effect.gen(function* () {
        const folder = yield* fs.readLink(path.join('/proc', pid, 'cwd'))
        if (!inside(folder)) return Option.none<RunProcess>()
        const name = yield* fs.readFileString(path.join('/proc', pid, 'comm')).pipe(Effect.orElseSucceed(() => 'unknown'))

        return Option.some({ pid: Number(pid), name: name.trim(), folder })
        // Another user's process, or one that ended meanwhile.
      }).pipe(Effect.orElseSucceed(() => Option.none<RunProcess>())),
    { concurrency: 16 },
  )

  return found.flatMap(entry => Option.toArray(entry))
})

/** `-F` prints one field per line: `p<pid>`, `c<command name>`, then `n<folder>`. */
const fromLsof = Effect.fnUntraced(function* (inside: (cwd: string) => boolean) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const output = yield* spawner
    .string(ChildProcess.make('/usr/sbin/lsof', ['-w', '-a', '-d', 'cwd', '-Fpcn'], { stdin: 'ignore' }))
    .pipe(Effect.orElseSucceed(() => ''))
  const found: Array<RunProcess> = []
  let pid = 0
  let name = 'unknown'
  for (const line of output.split('\n')) {
    const value = line.slice(1)
    if (line.startsWith('p')) pid = Number(value)
    if (line.startsWith('c')) name = value
    if (line.startsWith('n') && pid > 0 && inside(value)) found.push({ pid, name, folder: value })
  }

  return found
})
