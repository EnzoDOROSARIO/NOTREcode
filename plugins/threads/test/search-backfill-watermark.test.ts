import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { scanOf, StatementCounts } from '@notrecode/storage/statement-counts'
import { Effect, Logger, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { ThreadSearchIndex } from '../src/search.ts'
import { migrations } from '../src/store.ts'
import { database } from './harness.ts'

const participant = JSON.stringify({ id: 'mirror', kind: 'human', installation: null })

/** A message row written the way the federation mirror writes one: straight into `messages`, with no search entry. */
const mirrored = (sql: SqlClient.SqlClient, seq: number) =>
  sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
    VALUES (${`m-${seq}`}, 't', ${seq}, ${JSON.stringify([{ _tag: 'Text', text: `mirrored ${seq}` }])}, ${participant}, NULL, 'corr', 1000)`

const entryIds = (sql: SqlClient.SqlClient) =>
  Effect.map(sql<{ id: string }>`SELECT id FROM thread_search_entries WHERE kind = 'message' ORDER BY id`, rows => rows.map(row => row.id))

/**
 * Every start scanned every message for a missing search entry: 0.9 s warm and 20-26 s cold on the owner's database
 * (2026-12-19), all of it on the serve's event loop. A start now reads only the messages past the last one it checked.
 */
describe('thread search backfill', () => {
  it.live('indexes the messages past its watermark, their words too, and never rescans the ones before it', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      yield* Effect.forEach([1, 2, 3], seq => mirrored(sql, seq), { discard: true })

      yield* ThreadSearchIndex.backfill(sql)
      assert.deepStrictEqual(yield* entryIds(sql), ['m-1', 'm-2', 'm-3'])

      yield* sql`DELETE FROM thread_search_entries WHERE id = 'm-1'`
      yield* mirrored(sql, 4)
      yield* ThreadSearchIndex.backfill(sql)

      assert.deepStrictEqual(yield* entryIds(sql), ['m-2', 'm-3', 'm-4'], 'm-1 sits below the watermark; m-4 is past it')
      const words = yield* sql<{ id: string }>`SELECT e.id FROM thread_search_words JOIN thread_search_entries e ON e.rowid = thread_search_words.rowid
        WHERE thread_search_words MATCH 'mirrored' AND e.kind = 'message' ORDER BY e.id`
      assert.deepStrictEqual(
        words.map(row => row.id),
        ['m-2', 'm-3', 'm-4'],
        'the words follow each entry the moment it is written or deleted, not at the next start',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('checks 200 messages at a time with a rest after each, says once what it added, and looks at none of them again', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      const seqs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
      yield* sql.withTransaction(Effect.forEach(seqs(1, 450), seq => mirrored(sql, seq), { discard: true }))

      const logged: Array<string> = []
      const checkedPieces = Effect.gen(function* () {
        const pieces: Array<number> = []
        const rest = Effect.map(Effect.orDie(entryIds(sql)), ids => void pieces.push(ids.length))
        yield* ThreadSearchIndex.backfill(sql, { rest })

        return pieces
      }).pipe(Effect.provide(Logger.layer([Logger.make(entry => void logged.push(String(entry.message)))])))

      assert.deepStrictEqual(yield* checkedPieces, [200, 400, 450], 'the entries there are at each rest')
      assert.deepStrictEqual(logged, ['threads: search did not know the present text of 450 messages; it was added, and search finds them now'])

      assert.deepStrictEqual(yield* checkedPieces, [], 'every message is known: nothing to read, no rest')

      // Messages with their entry already, as every message of this plugin has: read once, never again, and nothing to say.
      yield* mirrored(sql, 451)
      yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text) VALUES ('m-451', 't', 'message', 'mirrored 451')`
      assert.deepStrictEqual(yield* checkedPieces, [451])
      assert.deepStrictEqual(yield* checkedPieces, [])
      assert.strictEqual(logged.length, 1)
    }).pipe(Effect.provide(database)),
  )

  it.live('a message stored late with an older time is found by the next check; the walk over all finds a changed text, a lost entry and a reused row', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      yield* sql.withTransaction(Effect.forEach([1, 2, 3, 4], seq => mirrored(sql, seq), { discard: true }))
      const rest = Effect.void
      yield* ThreadSearchIndex.backfill(sql, { rest })

      yield* mirrored(sql, 5)
      yield* sql`UPDATE messages SET at = 1 WHERE id = 'm-5'`
      yield* ThreadSearchIndex.backfill(sql, { rest })
      assert.deepStrictEqual(yield* entryIds(sql), ['m-1', 'm-2', 'm-3', 'm-4', 'm-5'], 'the check follows the order of storing, not the time')

      yield* sql`UPDATE messages SET parts = ${JSON.stringify([{ _tag: 'Text', text: 'rewritten' }])} WHERE id = 'm-1'`
      yield* sql`DELETE FROM thread_search_entries WHERE id IN ('m-2', 'm-5')`
      // SQLite gives the next message the row of a deleted newest one, which the check has passed already.
      yield* sql`DELETE FROM messages WHERE id = 'm-5'`
      yield* mirrored(sql, 6)
      yield* ThreadSearchIndex.backfill(sql, { rest })
      assert.deepStrictEqual(yield* entryIds(sql), ['m-1', 'm-3', 'm-4'], 'none of the three is past the watermark')

      yield* ThreadSearchIndex.backfill(sql, { rest, every: 'message' })
      const entries = yield* sql<{ id: string; text: string }>`SELECT e.id, e.text FROM thread_search_words JOIN thread_search_entries e
        ON e.rowid = thread_search_words.rowid WHERE thread_search_words MATCH 'rewritten OR mirrored' AND e.kind = 'message' ORDER BY e.id`
      assert.deepStrictEqual(
        entries.map(row => `${row.id} ${row.text}`),
        ['m-1 rewritten', 'm-2 mirrored 2', 'm-3 mirrored 3', 'm-4 mirrored 4', 'm-6 mirrored 6'],
      )
      const places = yield* sql<{ source: string }>`SELECT source FROM thread_search_backfill`
      assert.deepStrictEqual(
        places.map(row => row.source),
        ['messages'],
        'the walk ended, so the next one starts at the first message',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('a walk over all messages cut in the middle goes on from its place', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      yield* sql.withTransaction(
        Effect.forEach(
          Array.from({ length: 450 }, (_, index) => index + 1),
          seq => mirrored(sql, seq),
          { discard: true },
        ),
      )

      yield* Effect.exit(ThreadSearchIndex.backfill(sql, { rest: Effect.interrupt, every: 'message' }))
      assert.strictEqual((yield* entryIds(sql)).length, 200)

      let pieces = 0
      yield* ThreadSearchIndex.backfill(sql, { rest: Effect.sync(() => void (pieces += 1)), every: 'message' })
      assert.strictEqual(pieces, 2)
      assert.strictEqual((yield* entryIds(sql)).length, 450)
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-26: a stop of 646 ms fell in the walk's 17 minutes, and nothing kept said how far it was or how long a piece took.
  it.live('a walk over all messages is one span that counts what it looked at, also when it was cut; a check of the newest has none', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      yield* sql.withTransaction(
        Effect.forEach(
          Array.from({ length: 450 }, (_, index) => index + 1),
          seq => mirrored(sql, seq),
          { discard: true },
        ),
      )
      const spans: Array<Tracer.NativeSpan> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          if (span.name.startsWith('threads ')) spans.push(span)
          return span
        },
      })
      const walk = (options: Parameters<typeof ThreadSearchIndex.backfill>[1]) =>
        Effect.exit(ThreadSearchIndex.backfill(sql, options)).pipe(Effect.provideService(Tracer.Tracer, recording))

      yield* walk({ rest: Effect.interrupt, every: 'message' })
      yield* walk({ rest: Effect.void, every: 'message' })
      yield* walk({ rest: Effect.void })

      assert.deepStrictEqual(
        spans.map(span => [span.name, span.attributes.get('pieces'), span.attributes.get('messages')]),
        [
          ['threads search check', 1, 200],
          ['threads search check', 2, 250],
        ],
      )
      assert.isTrue(spans.every(span => typeof span.attributes.get('longestMs') === 'number'))
      assert.deepStrictEqual(
        spans.map(span => span.status._tag),
        ['Ended', 'Ended'],
      )
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-25, a copy of the owner's database: each piece of 200 walked the ids of all 798,746 messages, 120 ms instead of 1.6.
  it.live('a piece opens the messages of its own range, not every one', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      assert.isTrue(yield* ThreadSearchIndex.prepare(sql))
      yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
        VALUES ('t', 'Mirrored', NULL, ${participant}, 1000, 1000, NULL)`
      yield* mirrored(sql, 1)
      yield* StatementCounts.start(sql)
      yield* ThreadSearchIndex.backfill(sql, { rest: Effect.void, every: 'message' })

      const compared = (StatementCounts.read(sql)?.statements ?? []).filter(each => each.sent.includes('json_each(m.parts)'))
      assert.strictEqual(compared.length, 2, 'one looks for a difference, one writes it')
      const plans = yield* Effect.forEach(compared, each =>
        sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${each.sent}`,
          Array.from(each.sent.matchAll(/\?/gu), () => 1),
        ),
      )
      assert.deepStrictEqual(
        plans.flat().flatMap(step => scanOf(step.detail) ?? []),
        [],
      )
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
