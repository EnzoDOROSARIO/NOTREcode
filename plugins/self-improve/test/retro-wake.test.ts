import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { Deferred, Effect, Fiber, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { improveRecord } from '../src/contracts.ts'
import { makeSelfImprovePlugin, selfImprovePlugin } from '../src/index.ts'
import { database, demoFlaky, demoPlugin, inThread } from './harness.ts'

const failKey = 'failure:demo.flaky:DemoFailure'

const failIn = (kernel: KernelShape, thread: string) => Effect.ignore(kernel.invoke(demoFlaky, { fail: true }).pipe(withInvocation(inThread(thread))))

const reportIn = (kernel: KernelShape, thread: string, key: string) =>
  Effect.ignore(kernel.invoke(improveRecord, { kind: 'reported', key, excerpt: `${key} friction` }).pipe(withInvocation(inThread(thread))))

/*
 * The wake itself belongs to the triggers plugin (`wake.me` posts a message and runs the retro thread's agent), which
 * self-improve deliberately does not depend on: an installation without it must still record signals. So this seam
 * records what self-improve asks the kernel for, keyed by the real operation id, and the assertions below read it.
 */
interface Woke {
  readonly threadId: string | undefined
  readonly message: string | undefined
}

const wakeMeInput = Schema.Struct({
  threadId: Schema.optionalKey(Schema.String),
  on: Schema.String,
  target: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  once: Schema.optionalKey(Schema.Boolean),
})

const wakeMeSeam = defineOperation({
  id: 'wake.me',
  kind: 'mutation',
  description: 'Wakes a thread when its watched thing happened. Runs only when the user asked.',
  input: wakeMeInput,
  output: Schema.Struct({ summary: Schema.String }),
})

const wakeRecorder = (wakes: Array<Woke>) =>
  definePlugin({
    id: 'wake-recorder',
    version: '1.0.0',
    operations: [wakeMeSeam],
    setup: Effect.succeed([
      contribute(wakeMeSeam).impl({
        name: 'record',
        run: input =>
          Effect.sync(() => {
            wakes.push({ threadId: input.threadId, message: input.message })
            return { summary: 'recorded' }
          }),
      }),
    ]),
  })

/**
 * The same seam, but the first request stays open until the test releases it: that is how a second caller reaches the
 * same recurring key while the first wake is still in flight.
 */
const heldWakeRecorder = (wakes: Array<Woke>, arrived: Deferred.Deferred<void>, release: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'wake-held',
    version: '1.0.0',
    operations: [wakeMeSeam],
    setup: Effect.succeed([
      contribute(wakeMeSeam).impl({
        name: 'held',
        run: input =>
          Effect.gen(function* () {
            wakes.push({ threadId: input.threadId, message: input.message })
            if (wakes.length === 1) {
              yield* Deferred.succeed(arrived, void 0)
              yield* Deferred.await(release)
            }
            return { summary: 'recorded' }
          }),
      }),
    ]),
  })

/** A `wake.me` that dies after it may already have posted: the caller cannot tell whether a wake happened. */
const dyingWakeRecorder = (attempts: Array<Woke>) =>
  definePlugin({
    id: 'wake-dying',
    version: '1.0.0',
    operations: [wakeMeSeam],
    setup: Effect.succeed([
      contribute(wakeMeSeam).impl({
        name: 'die',
        run: input =>
          Effect.sync(() => {
            attempts.push({ threadId: input.threadId, message: input.message })
          }).pipe(Effect.andThen(Effect.die(new WakeCrashed({ message: 'the wake died before it answered' })))),
      }),
    ]),
  })

describe('retro wake', () => {
  it.effect('wakes the retro thread once the failure turns recurring, then keeps quiet for the window', () =>
    Effect.gen(function* () {
      const wakes: Array<Woke> = []
      const kernel = yield* makeKernel([demoPlugin, makeSelfImprovePlugin({ retroThread: 'retro' }), wakeRecorder(wakes)])
      yield* failIn(kernel, 't1')
      assert.deepStrictEqual(wakes, [], 'one thread is below the recurring threshold')
      yield* failIn(kernel, 't2')
      assert.deepStrictEqual(
        wakes.map(wake => wake.threadId),
        ['retro'],
        'the second thread makes the key recurring, and it wakes the configured thread',
      )
      const message = wakes[0]?.message ?? ''
      assert.include(message, failKey)
      assert.include(message, '2 hits across 2 threads')
      assert.include(message, 'mao improve signals', 'the wake names the free command that reads the signal')
      yield* failIn(kernel, 't3')
      yield* failIn(kernel, 't4')
      assert.lengthOf(wakes, 1, 'the same key wakes once per window, whatever the following hits')
      yield* TestClock.adjust('25 hours')
      yield* failIn(kernel, 't5')
      assert.lengthOf(wakes, 2, 'a later window wakes the same key again')
    }).pipe(Effect.provide(database)),
  )

  it.effect('wakes nothing when the installation set no retro thread', () =>
    Effect.gen(function* () {
      const wakes: Array<Woke> = []
      const kernel = yield* makeKernel([demoPlugin, selfImprovePlugin, wakeRecorder(wakes)])
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      assert.deepStrictEqual(wakes, [], 'an unset retroThread is the default: nothing wakes, nothing spends tokens')
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps waking the thread the setting names, and only that one', () =>
    Effect.gen(function* () {
      const wakes: Array<Woke> = []
      const kernel = yield* makeKernel([demoPlugin, makeSelfImprovePlugin({ retroThread: 'retro-b' }), wakeRecorder(wakes)])
      yield* Effect.forEach(['t1', 't2'], thread => failIn(kernel, thread), { discard: true })
      assert.deepStrictEqual(
        wakes.map(wake => wake.threadId),
        ['retro-b'],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('issues one wake when a second caller reaches the same recurring key while the first wake is open', () =>
    Effect.gen(function* () {
      const wakes: Array<Woke> = []
      const arrived = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const kernel = yield* makeKernel([demoPlugin, makeSelfImprovePlugin({ retroThread: 'retro' }), heldWakeRecorder(wakes, arrived, release)])
      yield* failIn(kernel, 't1')
      assert.deepStrictEqual(wakes, [], 'one thread is below the recurring threshold')
      const accepted = yield* Effect.forkChild(failIn(kernel, 't2'))
      yield* Deferred.await(arrived)
      yield* failIn(kernel, 't3')
      assert.lengthOf(wakes, 1, 'the second caller must not issue a wake the first one is already sending')
      yield* Deferred.succeed(release, void 0)
      yield* Fiber.join(accepted)
      assert.lengthOf(wakes, 1, 'the accepted wake counts once, and its receipt holds the window')
      yield* failIn(kernel, 't4')
      assert.lengthOf(wakes, 1, 'after the accepted wake the key stays quiet')
    }).pipe(Effect.provide(database)),
  )
})
