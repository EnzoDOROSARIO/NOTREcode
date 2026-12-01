import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Option, Queue, Stream } from 'effect'
import { type FleetExecEvent, fleetExec, fleetRun } from '../src/contracts.ts'
import { live, makeWorkspace, startCluster } from './cluster.ts'

/**
 * A worker over a real loopback WebSocket and a real `node` process: a loaded machine can spend over a second starting
 * one. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 15_000

/** Prints once, then runs until it is cancelled: it holds the worker's only slot for as long as the test needs it. */
const longProgram = 'console.log("ready"); setInterval(() => {}, 1_000)'

/** The first frame a streamed program produces, or none if the worker never streamed anything. */
const firstFrame = (events: Queue.Queue<FleetExecEvent>) => Queue.take(events).pipe(Effect.timeoutOption('10 seconds'))

describe('fleet placement with one slot per worker', () => {
  // 15 s: a real worker over a loopback WebSocket plus a real `node` process to hold and cancel.
  it.live(
    'a full worker is not picked until a slot frees',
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

          // A stream is its own request id and never enters `pending`, so a pick that counts only pending requests
          // calls this busy 1-slot worker idle and hands it a second program it cannot run.
          assert.strictEqual(cluster.coordinator.outstanding('worker-1'), 1, 'the live stream is in flight')
          assert.isTrue(Option.isNone(yield* cluster.coordinator.pickWorker({ tool: 'node' })), 'the only worker is at its slot cap')

          // Nothing else can take the command, so it runs here instead of queueing behind a stream that may never end.
          const run = yield* cluster.kernel.invoke(fleetRun, { command: 'echo here', workspace: workspace.root })
          assert.strictEqual(run.placement.chosen, 'local')
          assert.include(run.placement.summary, 'slot cap')
          assert.include(run.placement.summary, 'worker-1 1/1')
          assert.include(run.result.stdout, 'here')
          assert.strictEqual(run.result.ranOn, 'local')

          // Interrupting the stream frees the slot: `fleet.exec` answers for a cancelled program by sending `Cancel`,
          // so the slot is back before the interrupt returns.
          yield* Fiber.interrupt(consuming)
          assert.strictEqual(cluster.coordinator.outstanding('worker-1'), 0, 'the interrupted stream released the slot')
          const picked = yield* cluster.coordinator.pickWorker({ tool: 'node' })
          assert.isTrue(Option.isSome(picked))
          assert.strictEqual(Option.isSome(picked) ? picked.value.id : '', 'worker-1')
        }),
      ),
    deadline,
  )
})
