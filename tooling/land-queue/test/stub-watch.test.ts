import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schedule } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * A stub that runs the real `gates()` is cut off with its test run: `stub-watch.sh` must end the stub and every step of its
 * gate, which sit in process groups no signal to the run reaches. Each case runs the real stub and cuts it.
 */

/** The set-up is some twenty git and node starts, and a loaded host makes each slow. A stuck case ends here. */
const timeout = 90_000

/** Every live process of this machine: its pid, its group and its command line. */
const processTable = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const out = yield* spawner.string(ChildProcess.make('ps', ['-A', '-ww', '-o', 'pid=,pgid=,stat=,command='], { stdin: 'ignore' }))

  return out.split('\n').flatMap(line => {
    const [, pid, group, state = '', command = ''] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(line) ?? []

    return pid === undefined || state.startsWith('Z') ? [] : [{ pid: Number(pid), group: Number(group), command }]
  })
})

/** Asks until the answer is yes, at most `seconds`: a stub and its watcher are other processes, on the real clock. */
const within = <E, R>(seconds: number, ask: Effect.Effect<boolean, E, R>) =>
  ask.pipe(Effect.repeat({ until: yes => yes, times: seconds * 5, schedule: Schedule.spaced('200 millis') }))

const signal = (target: number, name: NodeJS.Signals) => Effect.ignore(Effect.try(() => process.kill(target, name)))

interface Case {
  readonly stub: string
  /** The file the stub's fake vitest adds a line to for each run, and the run to cut in. */
  readonly runs: string
  readonly during: number
  readonly cut: 'its test run is killed' | 'its test stops it'
}

const cutOff = ({ stub, runs, during, cut }: Case) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-stub-watch-' })
    const groups = new Set<number>()
    const left = Effect.map(processTable, rows => rows.filter(row => groups.has(row.group) || row.command.includes(root)))
    yield* Effect.addFinalizer(() =>
      Effect.ignore(Effect.flatMap(left, rows => Effect.forEach(new Set(rows.map(row => row.group)), group => signal(-group, 'SIGKILL')))),
    )

    // Stands in for the vitest main process a cut kills. It ends with this process, or a cut of this very file leaves it.
    const run = yield* spawner.spawn(
      ChildProcess.make('bash', ['-c', 'while kill -0 "$1"; do sleep 1; done', 'run', String(process.pid)], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      }),
    )
    const handle = yield* spawner.spawn(
      ChildProcess.make('bash', [new URL(stub, import.meta.url).pathname], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        env: { TMPDIR: root, NOTRECODE_TEST_OWNER_PID: String(Number(run.pid)) },
        extendEnv: true,
      }),
    )
    groups.add(Number(handle.pid))
    const started = Effect.gen(function* () {
      for (const folder of yield* fs.readDirectory(root)) {
        const lines = yield* fs.readFileString(path.join(root, folder, runs)).pipe(Effect.orElseSucceed(() => ''))
        if (lines.split('\n').length <= during) continue
        for (const row of yield* left) groups.add(row.group)
        // More than the stub's own group: a step of the gate is there to be left behind.
        return groups.size > 1
      }

      return false
    })
    assert.isTrue(yield* within(60, started), `the gate never started its test run ${during}`)

    if (cut === 'its test stops it') yield* signal(-Number(handle.pid), 'SIGTERM')
    else {
      yield* signal(Number(run.pid), 'SIGKILL')
      // The next run's sweep, or the cut run itself, deletes the run's temporary folder under the stub.
      yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.retry({ times: 5, schedule: Schedule.spaced('50 millis') }))
    }
    yield* within(
      10,
      Effect.map(left, rows => rows.length === 0),
    )
    assert.deepStrictEqual(yield* left, [])
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe.concurrent('a stub cut off leaves no process behind', () => {
  // The second run of system-deadline sleeps 300 s, so what a cut misses there is still running when the case looks.
  for (const each of [
    { stub: './gate-floor-stub.sh', runs: 'vitest-runs', during: 1, cut: 'its test run is killed' },
    { stub: './system-deadline-stub.sh', runs: 'system-runs', during: 2, cut: 'its test run is killed' },
    { stub: './system-deadline-stub.sh', runs: 'system-runs', during: 2, cut: 'its test stops it' },
  ] satisfies ReadonlyArray<Case>)
    it.live(`${each.stub}: ${each.cut}`, () => cutOff(each), timeout)
})
