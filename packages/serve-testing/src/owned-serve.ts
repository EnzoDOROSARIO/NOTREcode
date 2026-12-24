import { Lock } from '@notrecode/cli-testing/served'
import { Cause, Deferred, type Duration, Effect, FileSystem, Option, Path, Queue, Ref, Result, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, CommandLine } from 'effect/process'
import { stopSupervisorOnClose } from './scratch-supervisor.ts'

/** Whether `pid` still runs: signal 0 checks without delivering anything. */
const alive = (pid: number): boolean => {
  try {
    globalThis.process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The successor a server names as it starts one (`handed over to pid 12`) and as it lets its address go (`handed http://… to pid 12`). */
const handedTo = /\bhanded \S+ to pid (\d+)/gu

/**
 * `notre serve --port 0` from the bundle behind the test owner pipe, with `cat` holding the pipe's other end: Node closes a
 * child's stdin when that child exits, so a pipe written straight to the old server would end with it and take the
 * successor (which inherits it) down too. Here the pipe lives until the test closes the queue `cat` reads, the way a
 * launcher that owns a server and its successor would. Its stderr is kept for a failure message. For the proofs that
 * restart a server under a client (`notre serve --restart`).
 */
export const startOwnedServe = Effect.fn('owned serve start')(function* (options: {
  readonly bundle: string
  readonly home: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  /** Flags after `serve --port <port>` (`--hot`). */
  readonly args?: ReadonlyArray<string>
  /** A server started again on the port its predecessor bound keeps the page's origin, and so its browser storage. Default `0`. */
  readonly port?: number
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* stopSupervisorOnClose({ home: options.home })
  const owner = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const stderr = yield* Ref.make('')
  const read = (...segments: ReadonlyArray<string>) => fs.readFileString(path.join(options.home, ...segments)).pipe(Effect.orElseSucceed(() => ''))
  const servers = yield* Ref.make<ReadonlySet<number>>(new Set())
  /**
   * Adds every server the home names now: the lock and the served record, and each successor a handover line names (a server
   * that still boots or already drains is in neither file). The first server prints to stderr, a successor to `serve.log`.
   */
  const learn = Effect.gen(function* () {
    const files = yield* Effect.all([read('servers', 'serve.lock'), read('servers', 'served.json')])
    const printed = `${yield* Ref.get(stderr)}\n${yield* read('logs', 'serve.log')}`
    const named = [
      ...files.flatMap(text => Option.toArray(Schema.decodeUnknownOption(Lock)(text)).map(each => each.pid)),
      ...[...printed.matchAll(handedTo)].map(match => Number(match[1])),
    ]
    yield* Ref.update(servers, known => new Set([...known, ...named]))
  })
  /** Read before the pipe closes: a stopping server removes its lock and its record, then still writes until it exits. */
  const closeOwnerPipe = Effect.andThen(learn, Queue.end(owner))
  // The scratch directory goes only once every server exited, or their last writes (a compile cache flushed at exit) race
  // the removal.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* closeOwnerPipe
      const running = learn.pipe(
        Effect.andThen(Ref.get(servers)),
        Effect.map(pids => [...pids].filter(alive)),
      )
      const exited = (within: Duration.Input) =>
        running.pipe(
          Effect.repeat({ schedule: Schedule.spaced('100 millis'), while: pids => pids.length > 0 }),
          Effect.timeoutOption(within),
          Effect.map(Option.isSome),
        )
      if (yield* exited('30 seconds')) return
      // A successor `notre serve --restart` started from a one-shot CLI holds no owner pipe: it serves this test's scratch
      // home, so it is this test's to stop.
      const left = yield* running
      yield* Effect.sync(() => left.filter(alive).forEach(pid => globalThis.process.kill(pid, 'SIGTERM')))
      if (yield* exited('15 seconds')) return
      yield* Effect.logWarning(`notre serve (pid ${(yield* running).join(', ')}) still runs 15 s after SIGTERM, on the scratch home ${options.home}`)
    }),
  )
  const command = Result.getOrThrow(
    CommandLine.join([globalThis.process.execPath, options.bundle, 'serve', '--port', String(options.port ?? 0), ...(options.args ?? [])], { format: 'posix' }),
  )
  const child = yield* ChildProcess.make(`cat | ${command}`, {
    shell: '/bin/sh',
    cwd: options.cwd,
    env: { ...options.env, HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_OPEN: '0', NOTRECODE_TEST_OWNER_PIPE: '1' },
    extendEnv: true,
    stdin: { stream: Stream.fromQueue(owner), endOnDone: true },
  })
  // Ending the child ends `cat`, which closes the pipe for a successor too: this runs before that, while the files still
  // name it.
  yield* Effect.addFinalizer(() => closeOwnerPipe)
  yield* child.stderr.pipe(
    Stream.decodeText,
    Stream.runForEach(text => Ref.update(stderr, all => all + text)),
    Effect.forkScoped,
  )
  const url = yield* Deferred.make<string>()
  yield* child.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach(line => (line.startsWith('http://') ? Deferred.succeed(url, line).pipe(Effect.asVoid) : Effect.void)),
    Effect.forkScoped,
  )
  const bound = yield* Deferred.await(url).pipe(Effect.timeoutOption('120 seconds'))
  if (Option.isNone(bound)) return yield* Effect.die(new Error(`notre serve printed no address:\n${yield* Ref.get(stderr)}`))
  const lock = Schema.decodeUnknownSync(Lock)(yield* fs.readFileString(path.join(options.home, 'servers', 'serve.lock')))
  yield* Ref.update(servers, known => new Set([...known, lock.pid]))

  return { url: bound.value, pid: lock.pid, stderr: Ref.get(stderr), closeOwnerPipe }
})
