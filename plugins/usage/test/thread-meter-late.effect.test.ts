// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { Component } from '@effect/ui'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type UsageRecordInput, usageRecord } from '@notrecode/runtime-contracts/usage'
import type { MessagesEvent } from '@notrecode/threads/contracts'
import { IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { memoryUsageStore } from '../src/usage-store.ts'
import { usagePlugin } from '../src/usage-plugin.ts'
import { ThreadMeter } from '../src/ui/thread-meter.ts'

/**
 * An external agent (Claude Code, Codex) posts its answer, and its usage is recorded a moment later: the read the answer
 * asks for comes too early. The meter reads once more when the thread rests.
 */

const call: UsageRecordInput = {
  provider: 'scripted',
  model: 'small',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 40,
  cacheWriteTokens: 0,
  costMicros: 1_500,
  measured: true,
  thread: 'th-1',
}

/** Lets every fiber that can run do so, at the same clock time. */
const settled = Effect.repeat(Effect.yieldNow, { times: 50 })

describe('the usage meter of an external agent', () => {
  it.effect('shows usage recorded after the answer was posted, with no further answer', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call)
      const answers = yield* Queue.unbounded<MessagesEvent>()
      const reads = yield* Queue.unbounded<string>()
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.tap(() => Queue.offer(reads, operation.id))),
        invokeById: (operation, input) => kernel.invokeEncoded(operation, input),
        // The one stream the meter opens is the thread's messages.
        stream: operation =>
          Stream.fromQueue(answers).pipe(
            Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event)),
            Stream.orDie,
          ),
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
      assert.strictEqual(yield* Queue.take(reads), 'usage.thread')
      yield* settled
      assert.strictEqual(figure(), '1 step')

      yield* Queue.offer(answers, {
        _tag: 'Delta',
        cursor: 1,
        message: {
          id: 'm1',
          thread: 'th-1',
          seq: 1,
          author: { id: 'claude-code', kind: 'agent', installation: 'local' },
          onBehalfOf: null,
          parts: [{ _tag: 'Text', text: 'Done.' }],
          correlationId: 'c1',
          at: 0,
        },
      })
      assert.strictEqual(yield* Queue.take(reads), 'usage.thread')
      yield* kernel.invoke(usageRecord, call)
      yield* Effect.repeat(settled.pipe(Effect.andThen(TestClock.adjust('500 millis'))), { times: 8 })
      yield* settled

      assert.strictEqual(figure(), '2 steps')
      assert.strictEqual(yield* Queue.size(reads), 1, 'one more read, then none while the thread rests')
    }).pipe(Effect.scoped, Effect.provide(memoryUsageStore)),
  )
})
