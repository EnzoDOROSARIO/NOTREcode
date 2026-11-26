import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Clock, Effect, FileSystem, Layer, Option, Path, Schedule, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { sharedServerSlots } from '../src/shared-server/attach.ts'
import { ServerFile } from '../src/shared-server/slot.ts'
import { scratch } from './harness.ts'
import { spawnPty, type PtySession } from './pty.ts'

/**
 * Leaving the REPL as a thin client: `/exit`, Ctrl-D, Ctrl-C twice and SIGTERM each end the terminal within 2 s, and the
 * shared daemon stays up for the next one. The REPL hangs on the session it opened over the connection: before the
 * close, the process outlived every one of these four for minutes (QA 2026-11-26, item 1).
 */

const platform = Layer.mergeAll(NodeServices.layer, NodeSocket.layerWebSocketConstructor)
const decodeServerFile = Schema.decodeUnknownOption(Schema.fromJsonString(ServerFile))
const cli = `${import.meta.dirname}/../src/main.ts`

/** The daemon: long idle windows so only the test's finalizer stops it, and a 200 ms detach grace. */
const daemonKnobs = { MAOCODE_SHARED_SERVER_IDLE_MS: '120000', MAOCODE_SHARED_SERVER_PROJECT_IDLE_MS: '120000', MAOCODE_SHARED_SERVER_GRACE_MS: '200' } as const

const readServer = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(home, 'servers')
    const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []))
    const decoded = yield* Effect.forEach(
      names.filter(name => name !== 'key'),
      name =>
        fs.readFileString(path.join(directory, name, 'server.json')).pipe(
          Effect.map(text => decodeServerFile(text)),
          Effect.orElseSucceed(() => Option.none()),
        ),
      { concurrency: 'unbounded' },
    )
    const file = decoded.flatMap(Option.toArray)[0]
    return file === undefined ? undefined : { file, directory: path.join(directory, `${file.build}-${file.envKey}`) }
  })

const eventually = <A, E, R>(read: Effect.Effect<A | undefined, E, R>, message: string) =>
  Effect.gen(function* () {
    const found = yield* read.pipe(
      Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: (value): value is A => value !== undefined }),
      Effect.timeoutOption('60 seconds'),
    )
    if (Option.isNone(found) || found.value === undefined) return yield* Effect.fail(new Error(message))
    return found.value
  })

const spawnDaemon = (home: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const node = globalThis.process?.execPath ?? 'node'
    return yield* spawner.spawn(
      ChildProcess.make(node, [cli, 'server', 'run'], {
        env: { MAOCODE_HOME: home, ...daemonKnobs },
        extendEnv: true,
        stdin: 'ignore',
        killSignal: 'SIGKILL',
      }),
    )
  })

const killPid = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('kill', ['-KILL', `${pid}`], { stdin: 'ignore' }))
    yield* child.exitCode
  }).pipe(Effect.ignore)

/** The process a terminal's `script` wrapper starts: the only processes this test kills are the ones it spawned. */
const terminal = (options: { readonly home: string; readonly project: string; readonly pidFile: string; readonly args: ReadonlyArray<string> }) =>
  Effect.acquireRelease(
    spawnPty({
      args: options.args,
      cwd: options.project,
      env: { HOME: options.home, MAOCODE_HOME: options.home, PATH: globalThis.process?.env?.PATH ?? '/usr/bin:/bin' },
      pidFile: options.pidFile,
    }),
    session => session.handle.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')),
  )

/** How long the process took to be gone after the last thing typed or signalled, asserted at 2 s. */
const endedWithin = (session: PtySession, startedAt: number, what: string) =>
  Effect.gen(function* () {
    const exit = yield* session.exitWithin('3 seconds')
    const elapsed = (yield* Clock.currentTimeMillis) - startedAt
    assert.isTrue(Option.isSome(exit), `${what}: the REPL was still running ${elapsed} ms after ${what}`)
    assert.isAtMost(elapsed, 2_000, `${what}: the REPL took ${elapsed} ms to exit (limit 2000)`)
  })

describe('leaving the thin REPL', () => {
  it.live(
    'each exit path ends the terminal within 2 s and the shared daemon keeps serving',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const project = yield* fs.realPath(dirs.project)
        const daemon = yield* spawnDaemon(dirs.home)
        yield* Effect.addFinalizer(() => daemon.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore, Effect.timeoutOption('10 seconds')))
        const slot = yield* eventually(readServer(dirs.home), 'the shared server wrote no server.json')
        const token = (yield* fs.readFileString(path.join(slot.directory, 'token'))).trim()
        const stillServing = Effect.gen(function* () {
          assert.isTrue(yield* host.isAlive(daemon.pid), 'the shared daemon outlives every terminal that leaves')
          const info = yield* sharedServerSlots.daemonInfo({ url: slot.file.url, token })
          assert.isTrue(Option.isSome(info), 'the shared daemon answers server.info after a terminal left')
          assert.strictEqual(Option.getOrThrow(info).pid, daemon.pid, 'the daemon the terminals attached to is still the one serving')
        })
        let sequence = 0
        const open = Effect.gen(function* () {
          sequence += 1
          const session = yield* terminal({
            home: dirs.home,
            project,
            pidFile: path.join(dirs.root, `pty-${sequence}.pid`),
            args: ['repl'],
          })
          yield* session.waitFor('Ctrl-D to leave', 'the REPL printed its banner')
          return session
        })

        const byExit = yield* open
        const exitStarted = yield* Clock.currentTimeMillis
        yield* byExit.type('/exit\n')
        yield* endedWithin(byExit, exitStarted, '/exit')
        yield* stillServing

        const byCtrlD = yield* open
        const ctrlDStarted = yield* Clock.currentTimeMillis
        yield* byCtrlD.type('\u0004')
        yield* endedWithin(byCtrlD, ctrlDStarted, 'Ctrl-D')
        yield* stillServing

        const byCtrlC = yield* open
        yield* byCtrlC.type('\u0003')
        yield* byCtrlC.waitFor('Ctrl-C again to leave', 'the first Ctrl-C armed the exit')
        const ctrlCStarted = yield* Clock.currentTimeMillis
        yield* byCtrlC.type('\u0003')
        yield* endedWithin(byCtrlC, ctrlCStarted, 'Ctrl-C twice')
        yield* stillServing

        const bySignal = yield* open
        const pid = yield* bySignal.nodePid
        const signalStarted = yield* Clock.currentTimeMillis
        yield* killPid(pid)
        yield* endedWithin(bySignal, signalStarted, 'SIGTERM')
        yield* stillServing
      }).pipe(Effect.scoped, Effect.provide(platform)),
    180_000,
  )
})
