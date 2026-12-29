import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { Effect } from 'effect'
import { messagesList } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { createThread, database, send } from './harness.ts'

describe('messages.list around a message', () => {
  it.layer(database)(it => {
    it.effect('answers the page that holds the message, a quarter of it before, and goes on from there', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([threadsPlugin])
        const thread = yield* createThread(kernel)
        const other = yield* createThread(kernel)
        const sent = yield* Effect.forEach(
          Array.from({ length: 20 }, (_, index) => `message ${index + 1}`),
          text => send(kernel, thread.id, text),
        )
        const elsewhere = yield* send(kernel, other.id, 'another thread')
        const seqs = (input: { readonly around?: string; readonly aroundSeq?: number; readonly limit: number }) =>
          kernel
            .invoke(messagesList, { thread: thread.id, ...input })
            .pipe(Effect.map(page => ({ seqs: page.messages.map(item => item.seq), next: page.next })))
        const first = sent[0]?.seq ?? 0
        const at = (place: number) => first + place - 1

        assert.deepStrictEqual(yield* seqs({ around: sent[9]?.id ?? '', limit: 8 }), {
          seqs: [8, 9, 10, 11, 12, 13, 14, 15].map(at),
          next: at(15),
        })
        assert.deepStrictEqual(
          yield* seqs({ around: sent[0]?.id ?? '', limit: 4 }),
          { seqs: [1, 2, 3, 4].map(at), next: at(4) },
          'the first message has none before it',
        )
        assert.deepStrictEqual(yield* seqs({ around: sent[19]?.id ?? '', limit: 8 }), { seqs: [18, 19, 20].map(at), next: null }, 'the end of the thread')
        assert.deepStrictEqual(
          yield* seqs({ around: elsewhere.id, limit: 8 }),
          { seqs: [], next: null },
          'a message of another thread is not on any page of this one',
        )
        assert.deepStrictEqual(
          yield* seqs({ aroundSeq: at(10), limit: 8 }),
          yield* seqs({ around: sent[9]?.id ?? '', limit: 8 }),
          'a place reads the same page',
        )
        assert.deepStrictEqual(yield* seqs({ aroundSeq: at(1_000), limit: 8 }), { seqs: [18, 19, 20].map(at), next: null }, 'past the end: the newest message')
      }),
    )

    it.effect('stops on each side once the page fills the lines asked for, and never leaves the message out', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([threadsPlugin])
        const thread = yield* createThread(kernel)
        // Every message draws its author's line and one of its own.
        const sent = yield* Effect.forEach(
          Array.from({ length: 40 }, (_, index) => `message ${index + 1}`),
          text => send(kernel, thread.id, text),
        )
        const around = sent[19]?.id ?? ''
        const first = sent[0]?.seq ?? 0
        const read = (bound: { readonly aroundSeq?: number; readonly lines?: number; readonly maxBytes?: number }) =>
          kernel
            .invoke(messagesList, { thread: thread.id, ...(bound.aroundSeq === undefined ? { around } : {}), limit: 40, ...bound })
            .pipe(Effect.map(page => ({ places: page.messages.map(item => item.seq - first + 1), next: page.next === null ? null : page.next - first + 1 })))

        assert.deepStrictEqual(yield* read({ lines: 6 }), { places: [17, 18, 19, 20, 21, 22], next: 22 }, 'three before it, and three from it on')
        assert.deepStrictEqual(yield* read({ aroundSeq: first + 19, lines: 6 }), yield* read({ lines: 6 }), 'a place is cut the same way')
        assert.deepStrictEqual(yield* read({ maxBytes: 1 }), { places: [19, 20], next: 20 }, 'however few bytes, the message and the one before it')
        assert.deepStrictEqual(yield* read({ lines: 5_000 }), yield* read({}), 'a bound the page does not reach changes nothing')
      }),
    )
  })
})
