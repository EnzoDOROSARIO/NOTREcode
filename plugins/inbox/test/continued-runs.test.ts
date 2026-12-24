import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { definePlugin } from '@notrecode/kernel/plugin'
import { withInvocation } from '@notrecode/kernel/invocation'
import { awaitApproval, awaitEvent, awaitTimer, RunScope, runKind, runsGet, runsPlugin, runsRecover, runsSignal, runsWatch } from '@notrecode/runs'
import { DrivingSettings } from '@notrecode/runtime-contracts/services'
import { threadsPlugin } from '@notrecode/threads'
import { Deferred, Duration, Effect, Fiber, Queue, Ref, Schedule, Schema, Stream } from 'effect'
import { inboxPlugin } from '../src/index.ts'
import { alice, aliceRef, approve, bob, createThread, database, listInbox, startRun, takeUntil, upsertedByKind, watchInbox } from './harness.ts'

/** A run that asks for approval only after `first`, so the ask comes when no caller waits for the run any more. */
const asksLater = <E>(first: Effect.Effect<unknown, E, RunScope>) =>
  definePlugin({
    id: 'fixture-asks-later',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.later',
        description: 'Waits, then asks for approval.',
        input: Schema.Struct({}),
        output: Schema.Struct({}),
        run: () => Effect.andThen(first, Effect.as(awaitApproval('ship it'), {})),
      }),
    ]),
  })

const kernelWith = <E>(first: Effect.Effect<unknown, E, RunScope>, timerPollInterval: Duration.Input = '20 millis') =>
  makeKernelWithBus([threadsPlugin, runsPlugin({ timerPollInterval }), inboxPlugin, asksLater(first)])

/** A run that goes on with nobody's call carrying it still tells the people it then waits on (`runs.rested`). */
describe('a run that continues on its own', () => {
  it.live('asks in the inbox after the server took it back from a process that ended', () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>()
      const state = { armed: true }
      const kernel = yield* kernelWith(Effect.suspend(() => (state.armed ? Effect.andThen(Deferred.succeed(reached, undefined), Effect.never) : Effect.void)))
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const drive = yield* Effect.forkChild(startRun(kernel, { kind: 'fixture.later', input: {}, threadId: thread.id, runId: 'run-1' }))
      yield* Deferred.await(reached)
      state.armed = false
      yield* Fiber.interrupt(drive)

      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      const items = (yield* listInbox(kernel)).items
      assert.deepStrictEqual(
        items.map(item => [item.runId, item.participant, item.body]),
        [['run-1', aliceRef, 'ship it']],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('asks in the inbox while the recovery that continued it still rides another run', () =>
    Effect.gen(function* () {
      const drives = yield* Queue.unbounded<string>()
      const state = { armed: true }
      const kernel = yield* kernelWith(
        Effect.gen(function* () {
          const { runId } = yield* RunScope
          yield* Queue.offer(drives, runId)
          if (state.armed || runId === 'run-long') return yield* Effect.never
        }),
        '1 hour',
      )
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const start = (runId: string) => Effect.forkChild(startRun(kernel, { kind: 'fixture.later', input: {}, threadId: thread.id, runId }))
      const starts = [yield* start('run-long'), yield* start('run-asks')]
      yield* Queue.takeN(drives, 2)
      yield* Fiber.interruptAll(starts)
      state.armed = false
      yield* Effect.forkScoped(kernel.invoke(runsRecover, {}).pipe(withInvocation(alice)))

      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      assert.deepStrictEqual(
        (yield* listInbox(kernel)).items.map(item => item.runId),
        ['run-asks'],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('asks in the inbox after the server could read the project settings it was held back for', () =>
    Effect.gen(function* () {
      const readable = yield* Ref.make(false)
      const kernel = yield* kernelWith(Effect.void).pipe(
        Effect.provideService(DrivingSettings, {
          project: '/work/booted',
          applied: Effect.succeed('full-access'),
          trusted: () => Effect.succeed(false),
          differs: () => Effect.map(Ref.get(readable), can => (can ? undefined : { why: 'its settings could not be read', unread: true, untrusted: false })),
        }),
      )
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const held = { kind: 'fixture.later', input: {}, threadId: thread.id, runId: 'run-1' }
      const from = { ...alice, scope: { project: '/work/held' } }
      yield* startRun(kernel, { ...held, deferDrive: true }, from)
      // Its starter drives it, finds it held back and goes away, so no call carries the run when it goes on.
      const drive = yield* Effect.forkChild(startRun(kernel, held, from))
      yield* kernel
        .invoke(runsGet, { runId: 'run-1' })
        .pipe(
          Effect.repeat({ until: run => (run.reason ?? '').includes('could not be read'), schedule: Schedule.spaced('10 millis') }),
          Effect.timeout('8 seconds'),
        )
      yield* Fiber.interrupt(drive)
      assert.strictEqual((yield* kernel.invoke(runsRecover, {})).resumed.length, 0)
      assert.deepStrictEqual((yield* listInbox(kernel)).items, [])
      yield* Ref.set(readable, true)

      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      assert.deepStrictEqual(
        (yield* listInbox(kernel)).items.map(item => [item.runId, item.participant]),
        [['run-1', aliceRef]],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('asks in the inbox after its timer fired', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelWith(awaitTimer({ duration: '30 millis' }))
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const run = yield* startRun(kernel, { kind: 'fixture.later', input: {}, threadId: thread.id })
      assert.strictEqual(run.state, 'waiting')

      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('asks the thread’s creator, not whoever sent the event it waited for', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelWith(awaitEvent('built'))
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const run = yield* startRun(kernel, { kind: 'fixture.later', input: {}, threadId: thread.id })
      yield* kernel.invoke(runsSignal, { runId: run.runId, event: 'built' }).pipe(withInvocation(bob))

      yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
      assert.strictEqual((yield* listInbox(kernel, {}, alice)).items.length, 1)
      assert.deepStrictEqual((yield* listInbox(kernel, {}, bob)).items, [])
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('keeps one row through two takeovers, and answering the run clears it', () =>
    Effect.gen(function* () {
      const asking = definePlugin({
        id: 'fixture-asks-live',
        version: '1.0.0',
        setup: Effect.succeed([
          ...runKind({
            kind: 'fixture.asking',
            description: 'Asks as an agent CLI does, and asks again when another process takes the run back.',
            input: Schema.Struct({}),
            output: Schema.Struct({}),
            run: () =>
              Effect.as(
                awaitApproval('ship it', { key: 'call-1', live: true, request: { tool: 'Bash', input: { command: 'ship' }, cwd: null, agent: null } }),
                {},
              ),
          }),
        ]),
      })
      /** One server process on the same database: it ends with its scope, whatever its runs still wait for. */
      const process = makeKernelWithBus([threadsPlugin, runsPlugin({}), inboxPlugin, asking])
      const approvals = (kernel: Effect.Success<typeof process>) =>
        Effect.map(listInbox(kernel), page => page.items.filter(item => item.kind === 'needsApproval').map(item => [item.id, item.runId]))

      const first = yield* Effect.gen(function* () {
        const kernel = yield* process
        const thread = yield* createThread(kernel)
        const inbox = yield* watchInbox(kernel)
        const drive = yield* Effect.forkChild(startRun(kernel, { kind: 'fixture.asking', input: {}, threadId: thread.id, runId: 'run-1' }))
        yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
        yield* Fiber.interrupt(drive)
        return yield* approvals(kernel)
      }).pipe(Effect.scoped)
      assert.deepStrictEqual(
        first.map(([, runId]) => runId),
        ['run-1'],
      )

      /** The next process takes the run back; `asks` is how often the run has asked by then, over every process. */
      const takeover = (kernel: Effect.Success<typeof process>, asks: number) =>
        Effect.gen(function* () {
          const recovering = yield* Effect.forkChild(kernel.invoke(runsRecover, {}).pipe(withInvocation(alice)))
          yield* kernel.stream(runsWatch, { runId: 'run-1' }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
            Stream.take(asks),
            Stream.runDrain,
            withInvocation(alice),
          )
          assert.deepStrictEqual(yield* approvals(kernel), first)

          return recovering
        })

      yield* Effect.gen(function* () {
        const kernel = yield* process
        yield* Fiber.interrupt(yield* takeover(kernel, 2))
      }).pipe(Effect.scoped)

      yield* Effect.gen(function* () {
        const kernel = yield* process
        const inbox = yield* watchInbox(kernel)
        const recovering = yield* takeover(kernel, 3)
        yield* approve(kernel, 'run-1')
        yield* Fiber.join(recovering)
        yield* takeUntil(inbox.next, event => event._tag === 'Removed' || (event._tag === 'Upserted' && event.item.kind !== 'needsApproval'))
        assert.deepStrictEqual(yield* approvals(kernel), [])
      }).pipe(Effect.scoped)
    }).pipe(Effect.provide(database)),
  )

  it.live('tells the inbox how a turn asked again ended, while the recovery still waits for another answer', () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>()
      const asking = definePlugin({
        id: 'fixture-asks-then-fails',
        version: '1.0.0',
        setup: Effect.succeed([
          ...runKind({
            kind: 'fixture.asks-then-fails',
            description: 'Asks as an agent CLI does, then fails once the call that answered it returned.',
            input: Schema.Struct({}),
            output: Schema.Struct({}),
            run: () =>
              awaitApproval('ship it', { key: 'call-1', live: true, request: { tool: 'Bash', input: { command: 'ship' }, cwd: null, agent: null } }).pipe(
                Effect.andThen(Deferred.await(answered)),
                Effect.andThen(Effect.fail(new Error('the build broke'))),
              ),
          }),
        ]),
      })
      // No timer pass within the test: only the recovery itself can tell the inbox.
      const process = makeKernelWithBus([threadsPlugin, runsPlugin({ timerPollInterval: '1 hour' }), inboxPlugin, asking])
      const runIds = ['run-answered', 'run-open']
      const askedTimes = (kernel: Effect.Success<typeof process>, asks: number) =>
        Effect.forEach(
          runIds,
          runId =>
            kernel.stream(runsWatch, { runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'waitingApproval'),
              Stream.take(asks),
              Stream.runDrain,
              withInvocation(alice),
            ),
          { concurrency: 'unbounded', discard: true },
        )

      yield* Effect.gen(function* () {
        const kernel = yield* process
        const thread = yield* createThread(kernel)
        const inbox = yield* watchInbox(kernel)
        const drives = yield* Effect.forEach(runIds, runId =>
          Effect.forkChild(startRun(kernel, { kind: 'fixture.asks-then-fails', input: {}, threadId: thread.id, runId })),
        )
        yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
        yield* takeUntil(inbox.next, upsertedByKind('needsApproval'))
        yield* Fiber.interruptAll(drives)
      }).pipe(Effect.scoped)

      yield* Effect.gen(function* () {
        const kernel = yield* process
        const inbox = yield* watchInbox(kernel)
        const recovering = yield* Effect.forkScoped(kernel.invoke(runsRecover, {}).pipe(withInvocation(alice)))
        yield* askedTimes(kernel, 2)
        yield* approve(kernel, 'run-answered')
        yield* Deferred.succeed(answered, undefined)

        const event = yield* takeUntil(inbox.next, upsertedByKind('failed'))
        assert.strictEqual(event._tag === 'Upserted' ? event.item.runId : undefined, 'run-answered')
        assert.isUndefined(recovering.pollUnsafe())
      }).pipe(Effect.scoped)
    }).pipe(Effect.provide(database)),
  )
})
