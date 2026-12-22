import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Clock, Effect, FileSystem, Option, Path, Schedule } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * The incident: three scratch servers on the owner's Mac had been running 14 to 36 hours with the process that started them
 * gone. `gc` only reaps when someone runs it, so the server itself now carries a watchdog (`watch.ts`) that stops it once the
 * owner is gone or the lease ran out. Both bounds are the instance's own, so the cases below run with a short lease and a
 * fast poll; every process they start is one they stop.
 */
const idle = 'setInterval(() => {}, 1000)'

const spawnIdle = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host

    return yield* spawner.spawn(
      ChildProcess.make(host.execPath, ['-e', idle, ...args], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
    )
  })

/** A scratch instance as `up` leaves it: state, lease, an owner and a dev process group, and nothing else. */
const instance = (options: {
  readonly leaseAgeMs: number
  readonly leaseMs: number
  /** False leaves the recorded pid running a command line that is not this scratch's dev entry. */
  readonly namesDevEntry?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const layout = yield* Scratch.layout
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-verify-' })
    const home = path.join(dir, 'home')
    yield* fs.makeDirectory(home, { recursive: true })
    const owner = yield* spawnIdle(['notrecode-test-owner'])
    const dev = yield* spawnIdle(options.namesDevEntry === false ? [] : [layout.dev, '--port', '0', '--home', home])
    const now = yield* Clock.currentTimeMillis
    const state = {
      dir,
      home,
      project: dir,
      user: dir,
      scriptFile: dir,
      log: dir,
      evidence: dir,
      url: 'http://127.0.0.1:1',
      wsUrl: 'ws://127.0.0.1:1',
      devPid: Number(dev.pid),
      startedAt: new Date(now).toISOString(),
      owner: { pid: Number(owner.pid), command: `notrecode-test-owner` },
      leaseMs: options.leaseMs,
    }
    // The owner's recorded command line is the one `ps` reports, so the watchdog matches the pid it recorded.
    const processes = yield* Scratch.listProcesses
    const recorded = processes.find(entry => entry.pid === Number(owner.pid))
    yield* fs.writeFileString(path.join(dir, 'state.json'), JSON.stringify({ ...state, owner: { pid: Number(owner.pid), command: recorded?.command ?? '' } }))
    yield* Scratch.renew({ dir, now: now - options.leaseAgeMs })

    return { dir, devPid: Number(dev.pid), ownerPid: Number(owner.pid), owner }
  })

/** The watchdog, as `up` starts it: the scratch directory by environment, a poll short enough for a test. */
const runWatch = (dir: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const watch = path.resolve(import.meta.dirname, '..', 'src', 'scratch', 'watch.ts')

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(host.execPath, [watch], {
            env: { NOTRECODE_SCRATCH_DIR: dir, NOTRECODE_SCRATCH_WATCH_POLL_MS: '50' },
            extendEnv: true,
            stdin: 'ignore',
          }),
        )

        return Number(yield* handle.exitCode)
      }),
    )
  })

/** Waits for a process to be gone, bounded: the watchdog signals it, the test never sleeps on a guess. */
const waitGone = (pid: number) =>
  Effect.gen(function* () {
    const host = yield* Host
    const gone = yield* host
      .isAlive(pid)
      .pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: alive => !alive }), Effect.timeoutOption('20 seconds'), Effect.map(Option.isSome))

    return gone
  })

describe('scratch watchdog', () => {
  it.live(
    'stops the dev entry once the lease ran out, and says why in the scratch directory',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { dir, devPid } = yield* instance({ leaseAgeMs: 600_000, leaseMs: 60_000 })

        const code = yield* runWatch(dir)
        expect(code, 'the watchdog decided the instance was over').toBe(0)
        expect(yield* host.isAlive(devPid), 'the dev entry is gone').toBe(false)
        const log = yield* fs.readFileString(path.join(dir, 'watch.log'))
        expect(log).toContain('lease expired')
        expect(log).toContain(`stopped dev entry ${devPid}`)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'stops it when the process that started it is gone, though its lease is fresh',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { dir, devPid, ownerPid, owner } = yield* instance({ leaseAgeMs: 0, leaseMs: 3_600_000 })

        yield* host.signal({ pid: ownerPid, signal: 'SIGKILL' })
        yield* owner.exitCode.pipe(Effect.ignore)

        const code = yield* runWatch(dir)
        expect(code).toBe(0)
        expect(yield* waitGone(devPid), 'the dev entry followed its owner').toBe(true)
        const log = yield* fs.readFileString(path.join(dir, 'watch.log'))
        expect(log).toContain(`owner ${ownerPid}`)
        expect(log).toContain('is gone')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'signals nothing when the recorded pid is not this scratch dev entry, even with its lease long gone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { dir, devPid } = yield* instance({ leaseAgeMs: 600_000, leaseMs: 60_000, namesDevEntry: false })

        const code = yield* runWatch(dir)
        expect(code).toBe(0)
        expect(yield* host.isAlive(devPid), 'a pid that is not this instance is never signalled').toBe(true)
        const log = yield* fs.readFileString(path.join(dir, 'watch.log'))
        expect(log).toContain('nothing to stop')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  )
})
