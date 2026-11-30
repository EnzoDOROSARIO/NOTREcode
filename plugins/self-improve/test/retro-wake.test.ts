import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { makeSelfImprovePlugin, selfImprovePlugin } from '../src/index.ts'
import { database, demoFlaky, demoPlugin, inThread } from './harness.ts'

const failKey = 'failure:demo.flaky:DemoFailure'

const failIn = (kernel: KernelShape, thread: string) => Effect.ignore(kernel.invoke(demoFlaky, { fail: true }).pipe(withInvocation(inThread(thread))))

/*
 * The wake itself belongs to the triggers plugin (`wake.me` posts a message and runs the retro thread's agent), which
 * self-improve deliberately does not depend on: an installation without it must still record signals. So this seam
 * records what self-improve asks the kernel for, keyed by the real operation id, and the assertions below read it.
 */
interface Woke {
  readonly threadId: string | undefined
  readonly message: string | undefined
}

const wakeMeSeam = defineOperation({
  id: 'wake.me',
  kind: 'mutation',
  description: 'Wakes a thread when its watched thing happened. Runs only when the user asked.',
  input: Schema.Struct({
    threadId: Schema.optionalKey(Schema.String),
    on: Schema.String,
    target: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    once: Schema.optionalKey(Schema.Boolean),
  }),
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
})
