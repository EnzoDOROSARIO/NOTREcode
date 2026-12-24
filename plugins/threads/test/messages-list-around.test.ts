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
        const seqs = (input: { readonly around: string; readonly limit: number }) =>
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
      }),
    )
  })
})
