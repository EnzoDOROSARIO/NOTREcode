import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { Effect, Fiber, Ref, Schema, Stream } from 'effect'
import { approvalDigest } from '../src/approval-digest.ts'
import { awaitApproval, runKind } from '../src/authoring.ts'
import { runsApprove, runsGet, runsList, runsRecover, runsReject, runsStart, runsWatch } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

/**
 * A live approval (`awaitApproval(…, { live: true })`, an agent CLI's permission request mid-turn): the run shows the ordinary approval card while its body
 * keeps running and holding what asked, the answer is handed to that same body, and nothing drives the run a second time.
 */

const request = { tool: 'Bash', input: { command: 'rm -rf build' }, cwd: '/work/app', agent: 'claude-code' }

/** A body that counts how often it was entered, asks once, and answers with the decision it got. */
const livePlugin = (entered: Ref.Ref<number>) =>
  definePlugin({
    id: 'fixture-live',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.live',
        description: 'Asks one live approval and returns the decision.',
        input: Schema.Struct({}),
        output: Schema.Struct({ decision: Schema.String }),
        run: () =>
          Effect.gen(function* () {
            yield* Ref.update(entered, count => count + 1)
            const decision = yield* awaitApproval('the agent wants to run Bash', { key: 'call-1', request, live: true })

            return { decision: decision._tag }
          }),
      }),
    ]),
  })

/** Waits on the run's own journal until it asks, instead of sleeping. */
const asked = (kernel: Parameters<Parameters<typeof restart>[0]['use']>[0]['kernel'], runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
    Stream.take(1),
    Stream.runDrain,
  )

describe('a live approval', () => {
  it.effect('shows the approval card, hands the answer to the same body, and journals it', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'live' }))
            yield* asked(session.kernel, 'live')
            const parked = yield* session.kernel.invoke(runsGet, { runId: 'live' })
            assert.strictEqual(parked.state, 'waitingApproval')
            assert.deepStrictEqual(parked.pendingApproval?.request, {
              tool: 'Bash',
              agent: 'claude-code',
              cwd: '/work/app',
              account: null,
              digest: approvalDigest(request),
            })
            // The inbox and the card read the same pending list a native approval is in.
            assert.include(
              (yield* session.kernel.invoke(runsList, { states: ['parked'] })).map(run => run.runId),
              'live',
            )
            const approved = yield* session.kernel.invoke(runsApprove, { runId: 'live' }).pipe(withInvocation(human('bea')))
            assert.isTrue(approved.recorded)
            yield* Fiber.join(started)
            const done = yield* session.kernel.invoke(runsGet, { runId: 'live' })
            assert.strictEqual(done.state, 'completed')
            assert.deepStrictEqual(done.output, { decision: 'Approved' })
            assert.strictEqual(yield* Ref.get(entered), 1, 'the body that asked got the answer; no second body ran')
          }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.effect('returns a rejection to the body instead of failing the run', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'denied' }))
            yield* asked(session.kernel, 'denied')
            yield* session.kernel.invoke(runsReject, { runId: 'denied', reason: 'not that one' }).pipe(withInvocation(human('bea')))
            yield* Fiber.join(started)
            const done = yield* session.kernel.invoke(runsGet, { runId: 'denied' })
            assert.strictEqual(done.state, 'completed')
            assert.deepStrictEqual(done.output, { decision: 'Rejected' })
          }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.effect('keeps its lease while it waits: recovery and a second answer never start another body', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'held' }))
            yield* asked(session.kernel, 'held')
            const recovered = yield* session.kernel.invoke(runsRecover, {})
            assert.notInclude(
              recovered.resumed.map(run => run.runId),
              'held',
            )
            assert.notInclude(
              recovered.failed.map(failure => failure.runId),
              'held',
              'a wait whose drive is alive is not abandoned',
            )
            assert.strictEqual(yield* Ref.get(entered), 1)
            yield* session.kernel.invoke(runsApprove, { runId: 'held' }).pipe(withInvocation(human('bea')))
            yield* Fiber.join(started)
            // A late second answer is idempotent and drives nothing.
            yield* session.kernel.invoke(runsApprove, { runId: 'held' }).pipe(withInvocation(human('bea')))
            assert.strictEqual(yield* Ref.get(entered), 1)
            assert.strictEqual((yield* session.kernel.invoke(runsGet, { runId: 'held' })).state, 'completed')
          }),
      })
    }).pipe(Effect.provide(platform)),
  )

  // Real time: the asking kernel reads another process's answer at its poll, which TestClock would never reach.
  it.live('an answer from another process reaches the body that asked and never drives a second one', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: asking =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(asking.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'remote' }))
            yield* asked(asking.kernel, 'remote')
            // `notre runs approve` in a terminal: another kernel on the same journal, while the asking drive holds the lease.
            yield* restart({
              db,
              plugins: [livePlugin(entered)],
              use: terminal => Effect.asVoid(terminal.kernel.invoke(runsApprove, { runId: 'remote' }).pipe(withInvocation(human('bea')))),
            })
            yield* Fiber.join(started)
            assert.deepStrictEqual((yield* asking.kernel.invoke(runsGet, { runId: 'remote' })).output, { decision: 'Approved' })
            assert.strictEqual(yield* Ref.get(entered), 1, 'the terminal handed the answer over instead of driving the run itself')
          }),
      })
    }).pipe(Effect.provide(platform)),
  )

  /** A restart while a CLI asked: its keeper outlives the server, so the next server's drive must ask it again. */
  it.effect('a wait whose process ended is asked again by the next drive, and the answer reaches that drive', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      // The first process asks, then shuts down before anyone answers.
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'orphan' }))
            yield* asked(session.kernel, 'orphan')
            yield* Fiber.interrupt(started)
          }),
      })
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const recovering = yield* Effect.forkChild(session.kernel.invoke(runsRecover, {}))
            // The journal holds the first ask too: the second one is the new drive's.
            yield* session.kernel.stream(runsWatch, { runId: 'orphan' }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
              Stream.take(2),
              Stream.runDrain,
            )
            assert.strictEqual(yield* Ref.get(entered), 2, 'the next drive asked again')
            yield* session.kernel.invoke(runsApprove, { runId: 'orphan' }).pipe(withInvocation(human('bea')))
            yield* Fiber.join(recovering)
            const done = yield* session.kernel.invoke(runsGet, { runId: 'orphan' })
            assert.strictEqual(done.state, 'completed')
            assert.deepStrictEqual(done.output, { decision: 'Approved' })
          }),
      })
    }).pipe(Effect.provide(platform)),
  )

  it.effect('an answer given while no drive holds the wait is applied before the next drive, which reads it without asking', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const entered = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            const started = yield* Effect.forkChild(session.kernel.invoke(runsStart, { kind: 'fixture.live', input: {}, runId: 'answered' }))
            yield* asked(session.kernel, 'answered')
            yield* Fiber.interrupt(started)
          }),
      })
      yield* restart({
        db,
        plugins: [livePlugin(entered)],
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsApprove, { runId: 'answered' }).pipe(withInvocation(human('bea')))
            const done = yield* session.kernel.invoke(runsGet, { runId: 'answered' })
            assert.strictEqual(done.state, 'completed')
            assert.deepStrictEqual(done.output, { decision: 'Approved' })
            assert.strictEqual(yield* Ref.get(entered), 2)
          }),
      })
    }).pipe(Effect.provide(platform)),
  )
})
