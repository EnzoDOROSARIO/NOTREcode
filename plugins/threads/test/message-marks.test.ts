import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { messagesList, messagesSend } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database } from './harness.ts'

const session = 'agent.external.session'
const spent = 'agent.external.spent'
const Marks = Schema.Array(Schema.Struct({ kind: Schema.String, seq: Schema.Number }))

describe("a CLI session's messages are found by their marks", () => {
  it.live('messages stored before the marks are marked in batches, later ones as they are written', () =>
    Effect.gen(function* () {
      const first = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(first, { title: 'One session, long history' })
      const sql = yield* SqlClient.SqlClient
      const marks = Effect.flatMap(
        sql`SELECT kind, seq FROM message_marks WHERE thread_id = ${thread.id} ORDER BY kind, seq`,
        Schema.decodeUnknownEffect(Marks),
      )
      // The database as the version before left it: no marks, and a history longer than one batch.
      yield* sql`DROP TRIGGER message_marks_added`
      yield* sql`DROP TRIGGER message_marks_removed`
      yield* sql`DROP TABLE message_marks`
      yield* sql`DELETE FROM _migrations WHERE id = '021-message-marks'`
      const marker = JSON.stringify([
        { _tag: 'Extension', kind: session, data: {} },
        { _tag: 'Extension', kind: spent, data: {} },
      ])
      const quoted = JSON.stringify([{ _tag: 'Text', text: `the part "${session}" is only named here` }])
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 1 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1200)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'old-' || seq, ${thread.id}, seq, CASE seq WHEN 3 THEN ${marker} WHEN 1100 THEN ${marker} ELSE ${quoted} END,
          '{"id":"alice","kind":"human","installation":null}', NULL, NULL, 'old', seq FROM n`

      const kernel = yield* makeKernelWithBus([threadsPlugin])
      assert.deepStrictEqual(yield* marks, [
        { kind: session, seq: 3 },
        { kind: session, seq: 1100 },
        { kind: spent, seq: 3 },
        { kind: spent, seq: 1100 },
      ])

      const sent = yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Extension', kind: session, data: {} }] })
        .pipe(withInvocation(alice))
      const newest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: session, order: 'desc', limit: 2 })
      assert.deepStrictEqual(
        newest.messages.map(message => message.seq),
        [sent.seq, 1100],
      )
      assert.isNotNull(newest.next, 'an older one is left')
      const older = yield* kernel.invoke(messagesList, { thread: thread.id, extension: session, order: 'desc', limit: 2, cursor: newest.next ?? 0 })
      assert.deepStrictEqual([older.messages.map(message => message.seq), older.next], [[3], null])
      const oldest = yield* kernel.invoke(messagesList, { thread: thread.id, extension: spent, limit: 1 })
      assert.deepStrictEqual(
        oldest.messages.map(message => message.seq),
        [3],
      )

      yield* sql`DELETE FROM messages WHERE thread_id = ${thread.id} AND seq <= 1100`
      assert.deepStrictEqual(yield* marks, [{ kind: session, seq: sent.seq }], 'a message that goes takes its marks with it')
    }).pipe(Effect.provide(database)),
  )
})
