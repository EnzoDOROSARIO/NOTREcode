import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { claimProcessName, Host, titleProcess } from '@maocode/host'
import { Clock, Deferred, Effect, Fiber, FileSystem, Option, Path, PlatformError, Queue, Ref, Schedule, Schema, Stdio, Stream, SubscriptionRef } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { Socket } from 'effect/socket'
import { decodeClientFrame, encodeKeeperFrame, encodeKeeperRecord, type KeeperFrame, KeeperSpec, socketLines } from './wire.ts'

/**
 * The keeper: one small process per external CLI turn (plans/03-harness.md, zero-downtime restart). It owns the CLI child
 * and keeps every stdout line it printed, numbered from 1, so the server that drives the turn can hand its port to a new
 * server and exit at once: the new one re-attaches here, replays the lines the old one acknowledged without repeating
 * their effects, and carries on live. One server is attached at a time; the newest wins.
 *
 * Golden rule 13: it is titled `mao keeper <run> for <home>`, and it exits when its CLI ended and the attached server
 * said it is done, or when no server attached for `attachTimeoutMs` (it then stops the CLI first). It removes its record
 * and the directories the turn handed it on the way out.
 */

/** The keeper could not start serving: the turn's server reports it as a failed start and runs nothing. */
class KeeperStartFailed extends Schema.TaggedError<KeeperStartFailed>()('KeeperStartFailed', { message: Schema.String, hint: Schema.String }) {}

/** stderr kept for the run's reason line, like a CLI the server runs itself. */
const stderrLines = 20

interface Ended {
  readonly exitCode: number | null
  readonly signal: string | null
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const stdio = yield* Stdio.Stdio
  const first = yield* stdio.stdin.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead)
  const spec = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(KeeperSpec))(Option.getOrElse(first, () => ''))
  titleProcess(`mao keeper ${spec.runId} for ${spec.owner.home}`)

  const child = yield* spawner.spawn(
    ChildProcess.make(spec.binary, [...spec.args], {
      cwd: spec.cwd,
      env: spec.env,
      extendEnv: false,
      stdin: spec.stdin === null ? 'ignore' : 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      forceKillAfter: '1 second',
    }),
  )
  if (spec.stdin !== null)
    yield* Stream.run(Stream.make(new TextEncoder().encode(spec.stdin)), child.stdin).pipe(Effect.catchIf(PlatformError.isPlatformError, () => Effect.void))

  const lines: Array<string> = []
  const printed = yield* SubscriptionRef.make(0)
  const stderr: Array<string> = []
  const pump = yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line =>
      Effect.suspend(() => {
        lines.push(line)
        return SubscriptionRef.set(printed, lines.length)
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  )
  const pumpErr = yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line =>
      Effect.sync(() => {
        stderr.push(line)
        if (stderr.length > stderrLines) stderr.shift()
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  )
  const ended = yield* Deferred.make<Ended>()
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      const exit = yield* child.exitCode.pipe(
        Effect.map((code): Ended => ({ exitCode: Number(code), signal: null })),
        Effect.catchIf(PlatformError.isPlatformError, error => Effect.succeed<Ended>({ exitCode: null, signal: error.message })),
      )
      // Every line the CLI printed is kept before its end is announced.
      yield* Fiber.join(pump)
      yield* Fiber.join(pumpErr)
      yield* Deferred.succeed(ended, exit)
    }),
  )

  const acked = yield* Ref.make(0)
  const finished = yield* Deferred.make<void>()
  /** Which connection is the attached server: each Hello takes the next number, and older sessions end on their own. */
  const current = yield* SubscriptionRef.make(0)
  const attached = yield* Ref.make(0)
  const lastSeen = yield* Ref.make(yield* Clock.currentTimeMillis)
  const token = globalThis.crypto.randomUUID()

  const session = (socket: Socket.Socket) =>
    Effect.scoped(
      Effect.gen(function* () {
        const conn = yield* socketLines(socket)
        const frames = yield* Queue.unbounded<string>()
        yield* conn.lines.pipe(
          Stream.runForEach(line => Queue.offer(frames, line)),
          Effect.ensuring(Queue.shutdown(frames)),
          Effect.forkScoped,
        )
        const hello = decodeClientFrame(yield* Queue.take(frames).pipe(Effect.timeout('5 seconds')))
        if (Option.isNone(hello) || hello.value._tag !== 'Hello' || hello.value.token !== token) return
        const me = yield* SubscriptionRef.updateAndGet(current, at => at + 1)
        yield* Ref.update(attached, count => count + 1)
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            yield* Ref.update(attached, count => count - 1)
            yield* Ref.set(lastSeen, yield* Clock.currentTimeMillis)
          }),
        )
        const send = (frame: KeeperFrame) => conn.write(encodeKeeperFrame(frame))
        yield* send({ _tag: 'Welcome', acked: yield* Ref.get(acked), childPid: child.pid })
        const listen = Effect.gen(function* () {
          while (true) {
            const decoded = decodeClientFrame(yield* Queue.take(frames))
            if (Option.isNone(decoded)) continue
            const frame = decoded.value
            if (frame._tag === 'Ack') yield* Ref.update(acked, at => Math.max(at, frame.seq))
            if (frame._tag === 'Kill') yield* Effect.ignore(child.kill())
            if (frame._tag === 'Done') yield* Deferred.succeed(finished, undefined)
          }
        })
        let sent = hello.value.after
        const sendUpTo = (count: number) =>
          Effect.gen(function* () {
            while (sent < count) {
              sent += 1
              yield* send({ _tag: 'Line', seq: sent, text: lines[sent - 1] ?? '' })
            }
          })
        const stream = Effect.gen(function* () {
          yield* SubscriptionRef.changes(printed).pipe(
            Stream.map(count => Option.some(count)),
            Stream.merge(Stream.fromEffect(Effect.as(Deferred.await(ended), Option.none<number>()))),
            Stream.takeUntil(Option.isNone),
            Stream.runForEach(Option.match({ onNone: () => Effect.void, onSome: sendUpTo })),
          )
          const exit = yield* Deferred.await(ended)
          yield* sendUpTo(lines.length)
          yield* send({ _tag: 'Exit', lines: lines.length, exitCode: exit.exitCode, signal: exit.signal, stderr: [...stderr] })
          return yield* Effect.never
        })
        const superseded = SubscriptionRef.changes(current).pipe(
          Stream.filter(at => at !== me),
          Stream.runHead,
        )
        yield* Effect.raceAll([stream, listen, superseded])
      }),
    ).pipe(Effect.ignore)

  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  const address = server.address
  if (address._tag !== 'InetAddressV4' && address._tag !== 'InetAddressV6')
    return yield* new KeeperStartFailed({ message: 'the keeper bound no loopback TCP address', hint: 'Retry the turn; a keeper listens on 127.0.0.1 only.' })
  yield* Effect.forkScoped(server.run(socket => Effect.forkDetach(session(socket))))
  yield* fs.makeDirectory(path.dirname(spec.record), { recursive: true, mode: 0o700 })
  const host = yield* Host
  const staged = `${spec.record}.${String(host.pid)}`
  yield* fs.writeFileString(
    staged,
    encodeKeeperRecord({
      runId: spec.runId,
      pid: host.pid,
      port: address.port,
      token,
      childPid: child.pid,
      owner: spec.owner,
      account: spec.account,
    }),
    { mode: 0o600 },
  )
  yield* fs.rename(staged, spec.record)

  // Nobody attached for too long: the server that owned this turn is gone and none took it over.
  const abandoned = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    return (yield* Ref.get(attached)) === 0 && now - (yield* Ref.get(lastSeen)) > spec.attachTimeoutMs
  }).pipe(Effect.repeat({ schedule: Schedule.spaced('250 millis'), until: gone => gone }))

  const outcome = yield* Effect.raceFirst(Effect.as(Deferred.await(finished), 'done' as const), Effect.as(abandoned, 'abandoned' as const))
  if (outcome === 'abandoned' && !(yield* Deferred.isDone(ended))) {
    yield* Effect.ignore(child.kill())
    yield* Deferred.await(ended).pipe(Effect.timeout('5 seconds'), Effect.ignore)
  }
  yield* fs.remove(spec.record).pipe(Effect.ignore)
  yield* Effect.forEach(spec.cleanup, directory => Effect.ignore(fs.remove(directory, { recursive: true })), { discard: true })
})

/** The keeper run to completion: from a source checkout below, or as `mao __keeper` from a bundle or a compiled binary. */
export const runKeeper = (): void => NodeRuntime.runMain({})(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer)))

if (globalThis.process?.argv[1]?.endsWith('keeper-main.ts') === true) {
  claimProcessName()
  runKeeper()
}
