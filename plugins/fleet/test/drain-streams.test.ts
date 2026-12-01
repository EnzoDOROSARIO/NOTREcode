import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Fiber, Option, Queue, Stream } from 'effect'
import { type FleetExecEvent, fleetDrain, fleetExec } from '../src/contracts.ts'
import { live, makeWorkspace, startCluster } from './cluster.ts'

/**
 * A worker over a real loopback WebSocket and a real `node` process: a loaded machine can spend over a second starting
 * one. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 15_000

/** Prints once, then runs until it is cancelled: its stream stays live for as long as the test needs it. */
const longProgram = 'console.log("ready"); setInterval(() => {}, 1_000)'

/** Prints, then exits on its own: the stream ends without anyone cancelling it. */
const shortProgram = 'console.log("ready"); setTimeout(() => console.log("late"), 250)'

/** The first frame a streamed program produces, or none if the worker never streamed anything. */
const firstFrame = (events: Queue.Queue<FleetExecEvent>) => Queue.take(events).pipe(Effect.timeoutOption('10 seconds'))

describe('fleet.drain with streamed programs', () => {
  // 15 s: a real worker over a loopback WebSocket plus a real `node` process to cancel.
  it.live(
    'a draining worker counts a live stream as outstanding, so it answers 1 instead of calling itself idle',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: 1 })
          const workspace = yield* makeWorkspace([])
          const events = yield* Queue.unbounded<FleetExecEvent>()
          const consuming = yield* Effect.forkScoped(
            Stream.runForEach(
              cluster.kernel.stream(fleetExec, {
                workerId: 'worker-1',
                binary: process.execPath,
                args: ['-e', longProgram],
                workspace: workspace.root,
                timeoutMs: 60_000,
              }),
              event => Queue.offer(events, event),
            ),
          )
          const first = yield* firstFrame(events)
          assert.isTrue(Option.isSome(first), 'the worker streamed the program first line')

          // A stream is its own request id and never enters the pending map, so a drain that only counts pending
          // requests answers 0 here and the maintenance restart is sent into a running turn.
          assert.strictEqual(yield* cluster.coordinator.drain('worker-1', 50), 1, 'the live stream is outstanding, so the drain times out')

          yield* Fiber.interrupt(consuming)
        }),
      ),
    deadline,
  )

  // 15 s: a real worker over a loopback WebSocket plus a real `node` process that exits by itself.
  it.live(
    'a drain holds until a stream ends by itself and answers 0, so the restart is not sent while the program runs',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: 1 })
          const workspace = yield* makeWorkspace([])
          const events = yield* Queue.unbounded<FleetExecEvent>()
          const consuming = yield* Effect.forkScoped(
            Stream.runForEach(
              cluster.kernel.stream(fleetExec, {
                workerId: 'worker-1',
                binary: process.execPath,
                args: ['-e', shortProgram],
                workspace: workspace.root,
                timeoutMs: 60_000,
              }),
              event => Queue.offer(events, event),
            ),
          )
          const first = yield* firstFrame(events)
          assert.isTrue(Option.isSome(first), 'the worker streamed the program first line')

          // The stream is live when the drain starts: closing the connection now would fail it mid-program.
          assert.deepStrictEqual(yield* cluster.kernel.invoke(fleetDrain, { workerId: 'worker-1', timeoutMs: 10_000, confirm: true }), {
            workerId: 'worker-1',
            outstanding: 0,
          })
          const ended = yield* Fiber.await(consuming)
          assert.isTrue(Exit.isSuccess(ended), 'the stream ended by itself instead of failing with the drain')
          const collected = Array.from(yield* Queue.takeAll(events))
          const stdout = collected.flatMap(event => (event._tag === 'Stdout' ? [event.text] : [])).join('')
          assert.include(stdout, 'late')
          assert.deepStrictEqual(collected.at(-1), { _tag: 'Exited', exitCode: 0, signal: null, timedOut: false, ranOn: 'worker-1' })
        }),
      ),
    deadline,
  )
})
