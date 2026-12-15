import { PortablePaths } from '@notrecode/host/paths'
import { ExternalAgentFailure } from '@notrecode/agent-runtime-contracts'
import { Host } from '@notrecode/host'
import { Cause, Deferred, Duration, Effect, Fiber, FileSystem, Option, Path, Queue, Schedule, type Scope, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import {
  decodeKeeperFrame,
  decodeKeeperRecord,
  decodeSpoolEntry,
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

const keeperFile = (options: { readonly path: Path.Path; readonly home: string; readonly runId: string }, suffix: string) =>
  options.path.join(options.home, 'agent-runtimes', 'keepers', `${options.runId.replace(/[^\w.-]/gu, '_')}${suffix}`)

const recordOf = (options: { readonly path: Path.Path; readonly home: string; readonly runId: string }) => keeperFile(options, '.json')

/** The keeper's spool for a run (`SpoolEntry` lines), beside its record; it outlives the keeper until the turn settles. */
const spoolOf = (options: { readonly path: Path.Path; readonly home: string; readonly runId: string }) => keeperFile(options, '.spool.jsonl')

/** What a server may do on its keeper connection. */
interface KeeperControls {
  /** How many lines the CLI had printed when this server attached: a warm session's turn starts after them. */
  readonly printed: number
  readonly kill: Effect.Effect<void>
  readonly write: (text: string) => Effect.Effect<void>
  readonly endInput: Effect.Effect<void>
  /** Completes once the keeper's connection closed: its CLI can no longer read anything this server writes. */
  readonly ended: Effect.Effect<void>
}

/** What a keeper's spool holds: its CLI's lines, the highest one a server acknowledged, and how the CLI ended if it did. */
export interface Spooled {
  readonly lines: ReadonlyArray<{ readonly seq: number; readonly text: string }>
  readonly acked: number
  readonly exit: { readonly exitCode: number | null; readonly signal: string | null; readonly stderr: string } | null
}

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
  if (PortablePaths.isInsideBinary(host.script)) return [host.execPath, '__keeper']
  if (host.script.endsWith('.mjs')) return [host.execPath, host.script, '__keeper']
  return undefined
})

const keeperFailure = (message: string) =>
  new ExternalAgentFailure({
    message,
    hint: 'Retry agent.run. If it keeps failing, check that the installation home is writable (`notre doctor`), or look for `notre keeper` processes left running.',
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
  spec: Omit<KeeperSpec, 'record' | 'spool'> & { readonly home: string; readonly listenTimeoutMs: number },
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const command = yield* keeperCommand
  if (command === undefined) return yield* keeperFailure('this build cannot start a keeper process')
  const [program = '', ...args] = command
  const record = recordOf({ path, home: spec.home, runId: spec.runId })
  const spool = spoolOf({ path, home: spec.home, runId: spec.runId })
  yield* fs.remove(record).pipe(Effect.ignore)
  yield* fs.remove(spool).pipe(Effect.ignore)
  const { home: _home, listenTimeoutMs: _listenTimeoutMs, ...rest } = spec
  const keeperPid = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(program, args, { cwd: spec.cwd, detached: true, stdin: 'pipe', stdout: 'ignore', stderr: 'ignore', extendEnv: true }),
      )
      yield* Stream.run(Stream.make(new TextEncoder().encode(`${encodeKeeperSpec({ ...rest, record, spool })}\n`)), child.stdin)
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
      hint: 'Retry the run. On a loaded host, give keepers longer with `notre config set agent-runtimes.keeperAttachTimeoutMs <ms>`.',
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
 * the CLI; leaving the scope without it only detaches. The CLI's end returns without `Done`: the keeper keeps its spool
 * until the turn stored its receipt and calls `finish`.
 */
const attach = Effect.fn('keeper attach')(function* <E, F>(options: {
  readonly record: KeeperRecord
  readonly onLine: (line: { readonly seq: number; readonly text: string; readonly replay: boolean }) => Effect.Effect<void, E>
  readonly onAttached: (attached: { readonly childPid: number | null; readonly kill: Effect.Effect<void> }) => Effect.Effect<void>
  /**
   * The connection's controls, as soon as the keeper answered: stop the CLI (a server leaving before `Launched` still
   * stops what it launched), write a line to its stdin, and close that stdin.
   */
  readonly onConnected?: ((controls: KeeperControls) => Effect.Effect<void, F, Scope.Scope>) | undefined
  readonly authorize: Effect.Effect<void, F>
  /** The CLI's first stdin, sent with `Launch`, and whether it is all of it (`end`): a CLI that asks keeps it open. */
  readonly launch: { readonly input: string | null; readonly end: boolean }
  /** The last line this server has: 0 reads every line, null only the ones printed from now on (a warm session's turn). */
  readonly after?: number | null | undefined
  /** A warm session's turn ends at the line that answers it, not at its CLI's end: the CLI keeps running for the next. */
  readonly until?: ((text: string) => Effect.Effect<boolean>) | undefined
}) {
  const { dialKeeper } = yield* Effect.promise(() => import('./node.ts'))
  const socket = yield* dialKeeper(options.record.port)
  const conn = yield* socketLines(socket)
  const frames = yield* Queue.unbounded<string, Cause.Done>()
  const ended = yield* Deferred.make<void>()
  yield* conn.lines.pipe(
    Stream.runForEach(line => Queue.offer(frames, line)),
    // End, not shut down: a frame that arrived just before the peer closed (a Kill) is still read.
    Effect.ensuring(Effect.andThen(Queue.end(frames), Deferred.succeed(ended, undefined))),
    Effect.forkScoped,
  )
  const closed = keeperFailure('the keeper of this turn closed the connection before the CLI ended')
  const next: Effect.Effect<KeeperFrame, ExternalAgentFailure> = Effect.gen(function* () {
    const line = yield* Queue.take(frames).pipe(Effect.option)
    const frame = Option.flatMap(line, decodeKeeperFrame)
    if (Option.isNone(frame)) return yield* closed
    return frame.value
  })
  yield* conn.write(encodeClientFrame({ _tag: 'Hello', token: options.record.token, after: options.after === undefined ? 0 : options.after }))
  const welcome = yield* next
  if (welcome._tag !== 'Welcome') return yield* keeperFailure('the keeper of this turn did not answer as a keeper')
  const kill = conn.write(encodeClientFrame({ _tag: 'Kill' }))
  if (welcome.childPid === null) {
    yield* options.authorize
    yield* conn.write(encodeClientFrame({ _tag: 'Launch', input: options.launch.input, end: options.launch.end }))
  }
  // After the Launch, so a line written now follows the CLI's first input; still before `Launched`, so a server that
  // leaves from here on stops what it launched.
  if (options.onConnected !== undefined)
    yield* options.onConnected({
      printed: welcome.printed,
      kill,
      write: text => conn.write(encodeClientFrame({ _tag: 'Write', text })),
      endInput: conn.write(encodeClientFrame({ _tag: 'EndInput' })),
      ended: Deferred.await(ended),
    })
  if (welcome.childPid !== null) yield* options.onAttached({ childPid: welcome.childPid, kill })
  // A connection that closes before the CLI's `Exit` is either this server leaving (a hand-over: the keeper lives on) or a
  // keeper that died. A dead keeper's CLI has no owner left: it is stopped here by its process group, or it would run on
  // unseen (golden rule 13; runtime-hardening R4). A keeper still alive after a moment keeps its CLI.
  const host = yield* Host
  let child = welcome.childPid
  const keeperDead = host.isAlive(options.record.pid).pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive, times: 20 }),
    Effect.map(alive => !alive),
  )
  const orphaned = Effect.suspend(() =>
    child === null
      ? Effect.void
      : Effect.flatMap(keeperDead, dead => (dead && child !== null ? Effect.ignore(host.signalGroup({ pid: child, signal: 'SIGKILL' })) : Effect.void)),
  )
  while (true) {
    const frame = yield* next.pipe(Effect.onError(() => orphaned))
    if (frame._tag === 'Launched' && welcome.childPid === null) {
      child = frame.childPid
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
      if (options.until !== undefined && (yield* options.until(frame.text))) return { exitCode: 0, signal: null, stderr: '' }
      continue
    }
    if (frame._tag === 'Exit') return { exitCode: frame.exitCode, signal: frame.signal, stderr: frame.stderr.join('\n') }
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

/**
 * The spool a keeper left for a run whose keeper is gone (its server died, then it was abandoned): the lines in order, the
 * highest acknowledged one, and the CLI's end if it was recorded. None when there is no spool.
 */
const readSpool = Effect.fn('keeper spool read')(function* (options: { readonly home: string; readonly runId: string }) {
  const path = yield* Path.Path
  return yield* readSpoolFile(spoolOf({ path, home: options.home, runId: options.runId }))
})

/** A spool read from any file: a keeper's own, or a copy kept after its keeper and home were gone. None when unreadable. */
const readSpoolFile = Effect.fn('keeper spool file read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file).pipe(Effect.option)
  if (Option.isNone(text)) return Option.none<Spooled>()
  const lines: Array<{ readonly seq: number; readonly text: string }> = []
  let acked = 0
  let exit: Spooled['exit'] = null
  for (const raw of text.value.split('\n')) {
    // A torn last line (the keeper died mid-write) is not an entry: what precedes it still is.
    const entry = decodeSpoolEntry(raw)
    if (Option.isNone(entry)) continue
    const each = entry.value
    if (each._tag === 'Line' && each.seq === lines.length + 1) lines.push({ seq: each.seq, text: each.text })
    if (each._tag === 'Ack') acked = Math.max(acked, each.seq)
    if (each._tag === 'Exit') exit = { exitCode: each.exitCode, signal: each.signal, stderr: each.stderr.join('\n') }
  }
  return Option.some<Spooled>({ lines, acked, exit })
})

/**
 * Settles a run's keeper once its turn stored the receipt: tells a live keeper `Done` (it removes its spool and exits) and
 * removes the spool and record a dead one left. Idempotent: a replayed turn calls it again for nothing.
 */
const finish = Effect.fn('keeper finish')(function* (options: { readonly home: string; readonly runId: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const live = yield* find(options)
  if (Option.isSome(live)) {
    const { dialKeeper } = yield* Effect.promise(() => import('./node.ts'))
    yield* Effect.scoped(
      Effect.gen(function* () {
        const socket = yield* dialKeeper(live.value.port)
        const conn = yield* socketLines(socket)
        // Reading opens the connection; it ends when the keeper, done, closes it.
        const closed = yield* Effect.forkScoped(Stream.runDrain(conn.lines))
        yield* conn.write(encodeClientFrame({ _tag: 'Hello', token: live.value.token, after: 0 }))
        yield* conn.write(encodeClientFrame({ _tag: 'Done' }))
        yield* Fiber.join(closed)
      }),
    ).pipe(Effect.timeout('10 seconds'), Effect.ignore)
  }
  yield* fs.remove(spoolOf({ path, home: options.home, runId: options.runId })).pipe(Effect.ignore)
  if (Option.isNone(yield* find(options))) yield* fs.remove(recordOf({ path, home: options.home, runId: options.runId })).pipe(Effect.ignore)
})

/**
 * Stops a warm session's idle CLI the way it expects: closes its stdin, then waits until the CLI ended (or the keeper
 * went away), bounded. The keeper leaves once its CLI ended and nobody is attached.
 */
const reap = Effect.fn('keeper reap')(function* (record: KeeperRecord) {
  const { dialKeeper } = yield* Effect.promise(() => import('./node.ts'))
  yield* Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* dialKeeper(record.port)
      const conn = yield* socketLines(socket)
      const ended = yield* conn.lines.pipe(
        Stream.map(line => decodeKeeperFrame(line)),
        Stream.takeUntil(frame => Option.exists(frame, each => each._tag === 'Exit')),
        Stream.runDrain,
        Effect.forkScoped,
      )
      yield* conn.write(encodeClientFrame({ _tag: 'Hello', token: record.token, after: null }))
      yield* conn.write(encodeClientFrame({ _tag: 'EndInput' }))
      yield* Fiber.join(ended)
    }),
  ).pipe(Effect.timeout('15 seconds'), Effect.ignore)
})

export const KeeperClient = { start, find, attach, stop, finish, reap, readSpool, readSpoolFile, recordOf, spoolOf } as const
