import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Option, Path, Queue, Ref, Schedule, Stream } from 'effect'
import { makeCoordinator } from '../src/coordinator.ts'
import { type FleetExecEvent, fleetDrain, fleetEnroll, fleetExec } from '../src/contracts.ts'
import { fleetPlugin } from '../src/plugin.ts'
import { runWorker } from '../src/worker.ts'
import { joinWorker } from '../src/worker-main.ts'
import { live, makeWorkspace } from './cluster.ts'

/**
 * A drain is a decision, a lost socket is an accident. `fleet.drain` waits for what a worker holds and then closes it on
 * purpose, so the daemon that serves the machine has to stay down: the token its session was handed is revoked and the
 * close code says the session ended drained. Reading either as an ordinary loss is what made a drained machine rejoin,
 * undo the drain and fight the operator draining it again. A drain that gave up with work still in flight is the other
 * side of that line: the work it held was killed, so the session was lost, and the worker comes back by itself.
 *
 * Every case here opens a real loopback WebSocket and runs a real daemon; 15 s bounds a hang and asserts nothing about
 * speed.
 */
const deadline = 15_000

/** A worker home: a real temporary directory, removed with the test. */
const workerHome = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix })
    return path.join(root, 'worker')
  })

/** Prints once, then runs until it is killed: its stream is what a drain finds in flight. */
const longProgram = 'console.log("ready"); setInterval(() => {}, 1_000)'

describe('fleet drain ends the worker it drained', () => {
  // 15 s: a real coordinator, a real daemon over a loopback WebSocket and a second real daemon for the refused rejoin.
  it.live(
    'a completed drain ends the daemon and revokes the token it held, instead of rejoining',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, minFreeDiskBytes: 1024 * 1024 })
          const kernel = yield* makeKernel([fleetPlugin({ coordinator })])
          // Bound to w1 and spent by this join: the only way back is the rejoin token its Welcome hands out.
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'w1' })
          const home = yield* workerHome('maocode-drain-worker-')
          const joins = yield* Ref.make(0)
          const held = yield* Ref.make(Option.none<string>())
          const statuses = yield* Queue.unbounded<string>()
          const joined = yield* Deferred.make<void>()
          const running = yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'w1', home },
              {
                onJoined: Effect.gen(function* () {
                  yield* Ref.update(joins, count => count + 1)
                  yield* Deferred.succeed(joined, undefined)
                }),
                onWelcome: welcome => (welcome.rejoinToken === undefined ? Effect.void : Ref.set(held, Option.some(welcome.rejoinToken))),
                onStatus: line => Queue.offer(statuses, line).pipe(Effect.asVoid),
                reconnect: Schedule.spaced('10 millis'),
              },
            ).pipe(Effect.result),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))

          // The drain closes the connection: at main the daemon reads that close as any other loss, rejoins with the
          // token it kept, and the fiber this test awaits never settles.
          yield* kernel.invoke(fleetDrain, { workerId: 'w1', timeoutMs: 0, confirm: true })
          const ended = yield* Fiber.await(running).pipe(Effect.timeoutOption('10 seconds'))
          assert.isTrue(Option.isSome(ended), 'a drained daemon settles instead of rejoining its coordinator')
          if (Option.isNone(ended)) return
          assert.isTrue(Exit.isSuccess(ended.value), 'a drain is the coordinator telling this worker to stop, not a failure of it')
          assert.strictEqual(yield* Ref.get(joins), 1, 'the drained daemon joined once and came back no second time')
          assert.deepStrictEqual(yield* coordinator.liveWorkers, [], 'the drained worker never becomes eligible again')

          // The line names the one next step: this machine comes back only with a fresh enrollment token.
          const lines = Array.from(yield* Queue.takeAll(statuses)).join('\n')
          assert.include(lines, 'drained')
          assert.include(lines, 'mao fleet enroll --worker-id w1')

          // The token its session was handed died with the drain, so even a daemon that cannot read the close code —
          // one built before this behaviour — finds its rejoin refused instead of undoing the drain.
          const token = Option.getOrThrow(yield* Ref.get(held))
          const refusedHome = yield* workerHome('maocode-drain-refused-')
          const denied = yield* Effect.flip(Effect.scoped(runWorker({ url: enrollment.url, token, workerId: 'w1', homeDirectory: refusedHome })))
          assert.strictEqual(denied._tag, 'EnrollmentDenied', 'the rejoin token a completed drain revoked is refused')
          if (denied._tag !== 'EnrollmentDenied') return
          assert.include(denied.hint, 'mao fleet enroll --worker-id w1')
        }),
      ),
    deadline,
  )

  // 15 s: a real daemon over a loopback WebSocket plus a real `node` process the drain gives up on.
  it.live(
    'a drain that gave up with work in flight is not a completed drain: the worker rejoins',
    () =>
      live(
        Effect.gen(function* () {
          const coordinator = yield* makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, minFreeDiskBytes: 1024 * 1024 })
          const workspace = yield* makeWorkspace([])
          const setupServices = yield* Layer.build(Layer.merge(Workspace.layer('/fleet-installation'), ShellJobs.layer))
          const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(setupServices))
          const enrollment = yield* kernel.invoke(fleetEnroll, { workerId: 'w1' })
          const home = yield* workerHome('maocode-drain-busy-')
          const statuses = yield* Queue.unbounded<string>()
          const joined = yield* Deferred.make<void>()
          const rejoined = yield* Deferred.make<void>()
          const joins = yield* Ref.make(0)
          yield* Effect.forkScoped(
            joinWorker(
              { url: enrollment.url, token: enrollment.token, workerId: 'w1', home },
              {
                onJoined: Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(joins, joined => joined + 1)
                  if (count === 1) yield* Deferred.succeed(joined, undefined)
                  if (count === 2) yield* Deferred.succeed(rejoined, undefined)
                }),
                onStatus: line => Queue.offer(statuses, line).pipe(Effect.asVoid),
                reconnect: Schedule.spaced('10 millis'),
              },
            ),
          )
          yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))

          const events = yield* Queue.unbounded<FleetExecEvent>()
          yield* Effect.forkScoped(
            Stream.runForEach(
              kernel.stream(fleetExec, {
                workerId: 'w1',
                binary: process.execPath,
                args: ['-e', longProgram],
                workspace: workspace.root,
                timeoutMs: 60_000,
              }),
              event => Queue.offer(events, event),
            ).pipe(Effect.ignore),
          )
          const firstFrame = yield* Queue.take(events).pipe(Effect.timeoutOption('10 seconds'))
          assert.isTrue(Option.isSome(firstFrame), 'the worker streamed the program first line')

          // The drain waits 50 ms with the program still running, kills it and answers 1: work was left in flight, so
          // this session was lost, not drained, and the daemon has to come back and be drainable again once idle.
          assert.strictEqual(yield* coordinator.drain('w1', 50), 1, 'the live stream is outstanding, so the drain gives up')
          const back = yield* Deferred.await(rejoined).pipe(Effect.timeoutOption('10 seconds'))
          assert.isTrue(Option.isSome(back), 'a worker whose drain gave up rejoins instead of staying down')
          assert.strictEqual(yield* Ref.get(joins), 2, 'it joined, lost its session and joined again')

          const lines = Array.from(yield* Queue.takeAll(statuses)).join('\n')
          assert.include(lines, 'lost the coordinator')
          assert.notInclude(lines, 'drained')
        }),
      ),
    deadline,
  )
})
