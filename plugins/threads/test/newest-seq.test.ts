import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { threadsList } from '../src/contracts.ts'
import { threadsPlacementFacts } from '../src/facts-contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database, send } from './harness.ts'

describe('the number of a thread’s newest message', () => {
  // 2026-12-25: every count of the threads read a page of the messages' index per thread, 754 pages each time.
  it.live('is read from the thread itself, for old threads and for every writer', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const sql = yield* SqlClient.SqlClient
      const long = yield* createThread(first, { title: 'Long history' })
      const empty = yield* createThread(first, { title: 'Nothing said' })
      const insert = (thread: string, seq: number) =>
        sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
          VALUES (${`${thread}-${seq}`}, ${thread}, ${seq}, '[]', '{"id":"alice","kind":"human","installation":null}', NULL, NULL, 'old', ${seq})`
      // The database as the version before left it.
      yield* sql`DROP TRIGGER IF EXISTS thread_newest_seq`
      yield* Effect.ignore(sql`ALTER TABLE threads DROP COLUMN newest_seq`)
      yield* sql`DELETE FROM _migrations WHERE id = '028-thread-newest-seq'`
      yield* insert(long.id, 6)
      yield* insert(long.id, 7)

      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const facts = kernel.invoke(threadsPlacementFacts, {}).pipe(
        withInvocation(alice),
        Effect.map(read => new Map(read.facts.map(fact => [fact.thread, [fact.newestSeq, fact.empty]]))),
      )
      const after = (seq: number) =>
        new Map([
          [long.id, [seq, false]],
          [empty.id, [0, true]],
        ])
      assert.deepStrictEqual(yield* facts, after(7), 'filled for the threads already here')

      const sent = yield* send(kernel, long.id, 'one more')
      assert.deepStrictEqual(yield* facts, after(sent.seq))
      yield* insert(long.id, 9)
      assert.deepStrictEqual(yield* facts, after(9), 'a server of the version before still writes while it drains')
      yield* insert(long.id, 3)
      assert.deepStrictEqual(yield* facts, after(9), 'an old message back from the archive is not the newest')

      const plans = yield* statementPlans(sql, facts, statement => /\bAS newest_seq\b/u.test(statement))
      assert.lengthOf(plans, 1)
      assert.notMatch(JSON.stringify(plans), /COVERING INDEX sqlite_autoindex_messages/u, 'no look into the messages for each thread')

      const page = kernel.invoke(threadsList, {}).pipe(withInvocation(alice))
      assert.deepStrictEqual((yield* page).empty, [empty.id])
      assert.deepStrictEqual(
        yield* statementPlans(sql, page, statement => /\bFROM messages\b/u.test(statement)),
        [],
        'the list finds its empty rows without the messages',
      )
    }).pipe(Effect.provide(database)),
  )
})
