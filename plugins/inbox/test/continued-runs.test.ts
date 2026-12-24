import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { definePlugin } from '@notrecode/kernel/plugin'
import { withInvocation } from '@notrecode/kernel/invocation'
import { awaitApproval, awaitEvent, awaitTimer, RunScope, runKind, runsPlugin, runsRecover, runsSignal } from '@notrecode/runs'
import { DrivingSettings } from '@notrecode/runtime-contracts/services'
import { threadsPlugin } from '@notrecode/threads'
import { Deferred, Duration, Effect, Fiber, Queue, Ref, Schema } from 'effect'
import { inboxPlugin } from '../src/index.ts'
import { alice, aliceRef, bob, createThread, database, listInbox, startRun, takeUntil, upsertedByKind, watchInbox } from './harness.ts'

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
          differs: () => Effect.map(Ref.get(readable), can => (can ? undefined : { why: 'its settings could not be read', unread: true })),
        }),
      )
      const thread = yield* createThread(kernel)
      const inbox = yield* watchInbox(kernel)
      const held = { kind: 'fixture.later', input: {}, threadId: thread.id, runId: 'run-1', deferDrive: true }
      yield* startRun(kernel, held, { ...alice, scope: { project: '/work/held' } })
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
})
