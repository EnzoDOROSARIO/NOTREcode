import { assert, describe, it } from '@effect/vitest'
import { type BusTransport, EventBuses, memoryTransport } from '@notrecode/events-bus'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Layer } from 'effect'
import { threadsPlugin } from '../src/index.ts'
import { createThread, database, send, texts, watchMessages, watchThreads } from './harness.ts'

describe('the events of a stored message', () => {
  it.live('reach the bus in one write, the message before its thread, and both watchers at once', () =>
    Effect.gen(function* () {
      const memory = yield* memoryTransport()
      const transport = yield* memory.forBus
      const writes: Array<ReadonlyArray<string>> = []
      const recording: BusTransport = {
        ...transport,
        append: records =>
          Effect.suspend(() => {
            writes.push(records.map(record => record.topic))
            return transport.append(records)
          }),
      }
      // A wait no test reaches: the message arrives because the thread event sends it on, not because a timer ran.
      const bus = EventBuses.layerTransport({ transport: recording, batchMs: 3_600_000 })

      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([threadsPlugin])
        const thread = yield* createThread(kernel)
        const messages = yield* watchMessages(kernel, { thread: thread.id })
        const threads = yield* watchThreads(kernel, {})
        writes.length = 0

        yield* send(kernel, thread.id, 'hello')

        assert.deepStrictEqual(writes, [['threads.messages', 'threads.threads']])
        assert.deepStrictEqual(texts(yield* messages.next), ['hello'])
        assert.strictEqual((yield* threads.next)._tag, 'Upserted')
      }).pipe(Effect.provide(Layer.merge(database, bus)))
    }).pipe(Effect.scoped),
  )
})
