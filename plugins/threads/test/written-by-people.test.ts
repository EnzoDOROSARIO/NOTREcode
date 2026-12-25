import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesList, messagesSend, threadsTurns } from '../src/contracts.ts'
import { makeThreadsPlugin } from '../src/index.ts'
import { alice, createThread, database } from './harness.ts'

/** The turns are worked out without a pause, so a test waits for them and not for a timer. */
const filling = makeThreadsPlugin({ turnFill: { pause: 0, calm: 0, resumeAfter: 0 } })

/** 1,200 messages: a person wrote 1, 2, 300 and 301, an agent the others. */
const longThread = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([filling])
  const thread = yield* createThread(kernel, { title: 'A long run' })
  const sql = yield* SqlClient.SqlClient
  yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1200)
    INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
    SELECT 'm-' || seq, ${thread.id}, seq, '[{"_tag":"Text","text":"hi"}]',
      CASE WHEN seq IN (1, 2, 300, 301) THEN '{"id":"alice","kind":"human","installation":null}' ELSE '{"id":"coder","kind":"agent","installation":null}' END,
      NULL, NULL, 'c', seq FROM n`
  // Until every turn is known, a page may end early and say so (`turns.test.ts`).
  while ((yield* kernel.invoke(threadsTurns, { thread: thread.id })).missingBefore !== undefined) yield* Effect.yieldNow
  const page = (input: { readonly order: 'asc' | 'desc'; readonly limit: number; readonly cursor?: number }) =>
    Effect.map(kernel.invoke(messagesList, { thread: thread.id, author: 'human', ...input }), ({ messages, next }) => ({
      seqs: messages.map(message => message.seq),
      next,
    }))

  return { kernel, thread: thread.id, sql, page }
})

describe('what a person wrote in a thread', () => {
  it.live('is found without reading the messages of the others', () =>
    Effect.gen(function* () {
      const { page, sql } = yield* longThread
      assert.deepStrictEqual(yield* page({ order: 'desc', limit: 1 }), { seqs: [301], next: 301 })
      // An author nothing can parse: reading one of these rows' authors again would fail the page.
      yield* sql`UPDATE messages SET author = 'not json' WHERE seq NOT IN (1, 2, 300, 301)`
      assert.deepStrictEqual(yield* page({ order: 'desc', limit: 5 }), { seqs: [301, 300, 2, 1], next: null })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('comes in both orders, page by page, with what was written or removed since', () =>
    Effect.gen(function* () {
      const { kernel, page, sql, thread } = yield* longThread
      assert.deepStrictEqual(yield* page({ order: 'asc', limit: 3 }), { seqs: [1, 2, 300], next: 300 })
      assert.deepStrictEqual(yield* page({ order: 'asc', limit: 3, cursor: 300 }), { seqs: [301], next: null })
      assert.deepStrictEqual(yield* page({ order: 'desc', limit: 2, cursor: 301 }), { seqs: [300, 2], next: 2 })
      const sent = yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'one more' }] }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* page({ order: 'desc', limit: 2 }), { seqs: [sent.seq, 301], next: 301 })
      yield* sql`DELETE FROM messages WHERE thread_id = ${thread} AND seq IN (2, 301)`
      assert.deepStrictEqual(yield* page({ order: 'desc', limit: 2 }), { seqs: [sent.seq, 300], next: 300 })
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
