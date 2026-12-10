import { ExternalAgentFailure } from '@maocode/agent-runtime-contracts'
import { Host } from '@maocode/host'
import { Duration, Effect, Fiber, FileSystem, Option, Path, Queue, Schedule, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import {
  decodeKeeperFrame,
  decodeKeeperRecord,
  encodeClientFrame,
  encodeKeeperSpec,
  type KeeperFrame,
  type KeeperRecord,
  type KeeperSpec,
  socketLines,
} from './wire.ts'

/**
 * The server's side of the keeper (`keeper-main.ts`): start one for a CLI turn, find the one a previous server left for a
 * run, and attach to it. A keeper is reached on loopback with the token its record holds; the record lives under the
 * installation home, readable by its owner only.
 */

const recordOf = (options: { readonly path: Path.Path; readonly home: string; readonly runId: string }) =>
  options.path.join(options.home, 'agent-runtimes', 'keepers', `${options.runId.replace(/[^\w.-]/gu, '_')}.json`)

/**
 * How this build starts a keeper: the source entry beside this module in a checkout, else the running bundle or compiled
 * binary re-entered as `__keeper` (as the processes supervisor is). Undefined when neither is possible: the turn then
 * runs its CLI itself, as before.
 */
const keeperCommand = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const source = yield* path.fromFileUrl(new URL('./keeper-main.ts', import.meta.url)).pipe(Effect.option)
  if (Option.isSome(source) && (yield* fs.exists(source.value).pipe(Effect.orElseSucceed(() => false)))) return [host.execPath, source.value]
  if (host.script === undefined) return undefined
  if (host.script.includes('/$bunfs/')) return [host.execPath, '__keeper']
  if (host.script.endsWith('.mjs')) return [host.execPath, host.script, '__keeper']
  return undefined
})

const keeperFailure = (message: string) =>
  new ExternalAgentFailure({
    message,
    hint: 'Retry agent.run. If it keeps failing, check that the installation home is writable (`mao doctor`), or look for `mao keeper` processes left running.',
  })

/** A keeper the record names, when its process still runs: the one a previous server left for this run. */
const find = Effect.fn('keeper find')(function* (options: { readonly home: string; readonly runId: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const text = yield* fs.readFileString(recordOf({ path, home: options.home, runId: options.runId })).pipe(Effect.option)
  const record = Option.flatMap(text, decodeKeeperRecord)
  if (Option.isNone(record)) return Option.none<KeeperRecord>()
  return (yield* host.isAlive(record.value.pid)) ? record : Option.none<KeeperRecord>()
})

/**
 * Starts a keeper for one CLI turn and returns its record once it listens, waiting at most `listenTimeoutMs` (a loaded
 * host starts a node process slowly), and stops the keeper when it gave up: its CLI only starts once a server attached,
 * so nothing ran. It is detached and unreferenced, so this process's scope never stops it: its own rules do (see
 * `keeper-main.ts`). The spec, credentials included, goes on its stdin.
 */
const start = Effect.fn('keeper start')(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  spec: Omit<KeeperSpec, 'record'> & { readonly home: string; readonly listenTimeoutMs: number },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const command = yield* keeperCommand
  if (command === undefined) return yield* keeperFailure('this build cannot start a keeper process')
  const [program = '', ...args] = command
  const record = recordOf({ path, home: spec.home, runId: spec.runId })
  yield* fs.remove(record).pipe(Effect.ignore)
  const { home: _home, listenTimeoutMs: _listenTimeoutMs, ...rest } = spec
  const keeperPid = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(program, args, { cwd: spec.cwd, detached: true, stdin: 'pipe', stdout: 'ignore', stderr: 'ignore', extendEnv: true }),
      )
      yield* Stream.run(Stream.make(new TextEncoder().encode(`${encodeKeeperSpec({ ...rest, record })}\n`)), child.stdin)
      yield* child.unref
      return child.pid
    }),
  ).pipe(Effect.mapError(error => keeperFailure(`the keeper for this turn could not be started: ${error.message}`)))
  const ready = yield* fs
    .readFileString(record)
    .pipe(
      Effect.option,
      Effect.map(Option.flatMap(decodeKeeperRecord)),
      Effect.repeat({ schedule: Schedule.spaced('20 millis'), until: Option.isSome }),
      Effect.timeoutOption(Duration.millis(spec.listenTimeoutMs)),
    )
  const listening = Option.flatten(ready)
  if (Option.isNone(listening)) {
    yield* host.signal({ pid: keeperPid, signal: 'SIGTERM' }).pipe(Effect.ignore)
    return yield* new ExternalAgentFailure({
      message: `the keeper for this turn did not start listening within ${Duration.format(Duration.millis(spec.listenTimeoutMs))}; its CLI never ran`,
      hint: 'Retry the run. On a loaded host, give keepers longer with `mao config set agent-runtimes.keeperAttachTimeoutMs <ms>`.',
    })
  }
  return listening.value
})

/**
 * Attaches to a keeper and reads its CLI's lines in order. A keeper whose CLI has not started yet starts it on this
 * server's `Launch`, sent only after `authorize` committed that it may (so a turn whose record holds no launch never ran
 * one); `onAttached` then gets the CLI's pid. `onLine` gets each line with `replay: true` when an earlier server already
 * acknowledged it (rebuild state, repeat nothing) and `false` when it is new; each is acknowledged once handled, and
 * handling is uninterruptible, so a server that is handing over stops between two lines. `kill` asks the keeper to stop
 * the CLI; leaving the scope without it only detaches.
 */
const attach = Effect.fn('keeper attach')(function* <E, F>(options: {
  readonly record: KeeperRecord
  readonly onLine: (line: { readonly seq: number; readonly text: string; readonly replay: boolean }) => Effect.Effect<void, E>
  readonly onAttached: (attached: { readonly childPid: number | null; readonly kill: Effect.Effect<void> }) => Effect.Effect<void>
  readonly authorize: Effect.Effect<void, F>
}) {
  const { dialKeeper } = yield* Effect.promise(() => import('./node.ts'))
  const socket = yield* dialKeeper(options.record.port)
  const conn = yield* socketLines(socket)
  const frames = yield* Queue.unbounded<string>()
  yield* conn.lines.pipe(
    Stream.runForEach(line => Queue.offer(frames, line)),
    Effect.ensuring(Queue.shutdown(frames)),
    Effect.forkScoped,
  )
  const closed = keeperFailure('the keeper of this turn closed the connection before the CLI ended')
  const next: Effect.Effect<KeeperFrame, ExternalAgentFailure> = Effect.gen(function* () {
    const line = yield* Queue.take(frames).pipe(Effect.option)
    const frame = Option.flatMap(line, decodeKeeperFrame)
    if (Option.isNone(frame)) return yield* closed
    return frame.value
  })
  yield* conn.write(encodeClientFrame({ _tag: 'Hello', token: options.record.token, after: 0 }))
  const welcome = yield* next
  if (welcome._tag !== 'Welcome') return yield* keeperFailure('the keeper of this turn did not answer as a keeper')
  const kill = conn.write(encodeClientFrame({ _tag: 'Kill' }))
  if (welcome.childPid === null) {
    yield* options.authorize
    yield* conn.write(encodeClientFrame({ _tag: 'Launch' }))
  } else yield* options.onAttached({ childPid: welcome.childPid, kill })
  while (true) {
    const frame = yield* next
    if (frame._tag === 'Launched' && welcome.childPid === null) {
      yield* options.onAttached({ childPid: frame.childPid, kill })
      continue
    }
    if (frame._tag === 'Line') {
      yield* Effect.uninterruptible(
        Effect.andThen(
          options.onLine({ seq: frame.seq, text: frame.text, replay: frame.seq <= welcome.acked }),
          conn.write(encodeClientFrame({ _tag: 'Ack', seq: frame.seq })),
        ),
      )
      continue
    }
    if (frame._tag === 'Exit') {
      yield* conn.write(encodeClientFrame({ _tag: 'Done' }))
      return { exitCode: frame.exitCode, signal: frame.signal, stderr: frame.stderr.join('\n') }
    }
  }
})

/**
 * Asks a keeper to stop its CLI from a server that is not following its turn (a run cancelled while no drive is attached
 * here), and waits until the keeper says the CLI ended or closes the connection: the keeper's own kill escalates to
 * SIGKILL, so this is bounded by its grace.
 */
const stop = Effect.fn('keeper stop')(function* (record: KeeperRecord) {
  const { dialKeeper } = yield* Effect.promise(() => import('./node.ts'))
  yield* Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* dialKeeper(record.port)
      const conn = yield* socketLines(socket)
      // Reading opens the connection: it starts before the first write, as in `attach`.
      const ended = yield* conn.lines.pipe(
        Stream.map(line => decodeKeeperFrame(line)),
        Stream.takeUntil(frame => Option.exists(frame, each => each._tag === 'Exit')),
        Stream.runDrain,
        Effect.forkScoped,
      )
      yield* conn.write(encodeClientFrame({ _tag: 'Hello', token: record.token, after: 0 }))
      yield* conn.write(encodeClientFrame({ _tag: 'Kill' }))
      yield* Fiber.join(ended)
    }),
  )
})

export const KeeperClient = { start, find, attach, stop, recordOf } as const
