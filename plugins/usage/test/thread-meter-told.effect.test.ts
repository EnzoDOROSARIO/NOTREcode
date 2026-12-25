// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { type UsageRecordInput, usageRecord } from '@notrecode/runtime-contracts/usage'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type ThreadUsage, usageWatchThread } from '../src/usage-contracts.ts'
import { ThreadMeter } from '../src/ui/thread-meter.ts'
import { usagePlugin } from '../src/usage-plugin.ts'
import { memoryUsageStore } from '../src/usage-store.ts'

/**
 * The line under the message box is told what its thread spent. It used to ask `usage.thread` after every message of an
 * agent, 28 times in one minute of work, though the figures move only when a model call is recorded. An external agent
 * (Claude Code, Codex) posts its answer first and has its usage recorded a moment later, which that asking met by luck.
 */

const call = (thread: string, once?: string): UsageRecordInput => ({
  provider: 'scripted',
  model: 'small',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 40,
  cacheWriteTokens: 0,
  costMicros: 1_500,
  measured: true,
  thread,
  ...(once === undefined ? {} : { once }),
})

/** Lets every fiber that can run do so, at the same clock time. */
const settled = Effect.repeat(Effect.yieldNow, { times: 200 })

const pass = (seconds: number) =>
  Effect.repeat(settled.pipe(Effect.andThen(TestClock.adjust('500 millis'))), { times: seconds * 2 }).pipe(Effect.andThen(settled))

/** Follows `thread` and hands back the steps of every reading that arrived since the last look. */
const following = (kernel: KernelShape, thread: string) =>
  Effect.gen(function* () {
    const readings = yield* Queue.unbounded<ThreadUsage>()
    yield* kernel.stream(usageWatchThread, { threadId: thread }).pipe(
      Stream.runForEach(usage => Queue.offer(readings, usage)),
      Effect.forkScoped,
    )
    yield* settled

    return { steps: Effect.map(Queue.clear(readings), all => all.map(usage => usage.steps)) }
  })

describe('usage.watchThread', () => {
  it.effect('sends the figures at once, then after a call recorded in this thread, and nothing while nothing is recorded', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([usagePlugin])
      yield* kernel.invoke(usageRecord, call('th-1'))
      const watched = yield* following(kernel, 'th-1')
      assert.deepStrictEqual(yield* watched.steps, [1])
      yield* pass(60)
      assert.deepStrictEqual(yield* watched.steps, [], 'a quiet minute sends nothing')

      yield* kernel.invoke(usageRecord, call('th-1'))
      yield* settled
      assert.deepStrictEqual(yield* watched.steps, [2], 'at once, with no wait after a quiet time')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )

  it.effect('says nothing for a call of another thread, nor for one already counted', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([usagePlugin])
      yield* kernel.invoke(usageRecord, call('th-1', 'answer-1'))
      const watched = yield* following(kernel, 'th-1')
      assert.deepStrictEqual(yield* watched.steps, [1])

      yield* kernel.invoke(usageRecord, call('th-2'))
      yield* kernel.invoke(usageRecord, call('th-1', 'answer-1'))
      yield* pass(10)
      assert.deepStrictEqual(yield* watched.steps, [])
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )

  it.effect('a burst of calls is one more reading when the pause ends, with every call in it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([usagePlugin])
      const watched = yield* following(kernel, 'th-1')
      assert.deepStrictEqual(yield* watched.steps, [0])
      yield* Effect.repeat(kernel.invoke(usageRecord, call('th-1')), { times: 9 })
      yield* pass(10)
      assert.deepStrictEqual(yield* watched.steps, [10])
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )
})

const page = (state: 'hidden' | 'visible') =>
  Effect.sync(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  })

/** The line of a thread with one recorded call, drawn over a real kernel; `asked` names every call it makes. */
const drawn = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([usagePlugin])
  yield* kernel.invoke(usageRecord, call('th-1'))
  const asked: Array<string> = []
  const client = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: (operation, input) =>
      Effect.andThen(
        Effect.sync(() => asked.push(operation.id)),
        kernel.invoke(operation, input),
      ),
    invokeById: (operation, input) =>
      Effect.andThen(
        Effect.sync(() => asked.push(operation)),
        kernel.invokeEncoded(operation, input),
      ),
    // Counted when it is opened: one stream value is opened again each time the tab is shown.
    stream: (operation, input) =>
      Stream.suspend(() => {
        asked.push(operation.id)
        return kernel.stream(operation, input)
      }),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => document.body.appendChild(document.createElement('div'))),
    created => Effect.sync(() => created.remove()),
  )
  const figure = () => element.querySelector('[data-meter="stats"]')?.textContent
  const meter = ThreadMeter.pipe(
    Component.provide([
      Layer.succeed(IslandParams, IslandParams.of({ threadId: 'th-1' })),
      Layer.succeed(IslandInstance, IslandInstance.of({ id: 'p1', live: () => true })),
    ]),
  )
  yield* BrowserHost.mountEffect(meter, {}, element, { head: false }).pipe(Effect.provideService(KernelClient, client))
  yield* settled

  return { kernel, asked, figure }
})

describe('the line under the message box', () => {
  it.effect('shows usage recorded after the answer was posted, and asks the server for nothing', () =>
    Effect.gen(function* () {
      const { kernel, asked, figure } = yield* drawn
      assert.strictEqual(figure(), '1 step')

      yield* kernel.invoke(usageRecord, call('th-1'))
      yield* pass(4)
      assert.strictEqual(figure(), '2 steps')
      assert.deepStrictEqual(asked, ['usage.watchThread'], 'one stream, opened once, and no other call')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )

  it.effect('is sent nothing while its tab is hidden, and shows the current figures at once when it is back', () =>
    Effect.gen(function* () {
      const { kernel, asked, figure } = yield* drawn
      yield* page('hidden')
      yield* settled
      yield* Effect.repeat(kernel.invoke(usageRecord, call('th-1')).pipe(Effect.andThen(pass(3))), { times: 4 })
      assert.strictEqual(figure(), '1 step')

      yield* page('visible')
      yield* settled
      assert.strictEqual(figure(), '6 steps')
      assert.deepStrictEqual(asked, ['usage.watchThread', 'usage.watchThread'], 'opened again once, not once per call')
    }).pipe(Effect.ensuring(page('visible')), Effect.scoped, Effect.provide(memoryUsageStore)),
  )
})
