import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Fiber, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { threadsSearch } from '../src/contracts.ts'
import { makeThreadsPlugin, threadsPlugin } from '../src/index.ts'
import { ThreadSearch } from '../src/search.ts'
import { alice, createThread, database, send } from './harness.ts'

/** 60 threads, several of them updated in the same millisecond, and 3,000 messages: `common` is in nearly every one. */
const fill = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const author = JSON.stringify({ id: 'alice', kind: 'human', installation: null })
  const threads = Array.from({ length: 60 }, (_, index) => ({
    id: `t${String(index).padStart(2, '0')}`,
    title: index % 7 === 0 ? `Garden ${index}` : `Plan ${index}`,
    updated: 1_000 + Math.floor(index / 4),
    archived: index % 11 === 0 ? 5 : null,
  }))
  const entries = Array.from({ length: 3_000 }, (_, index) => ({
    id: `m${index}`,
    // The first threads are the longest.
    thread: threads[Math.floor((((index * 7_919) % 3_000) / 3_000) ** 2 * 60)]?.id,
    text: [
      index % 20 === 0 ? 'nothing here' : 'common words',
      index % 9 === 0 ? 'house house' : '',
      index % 13 === 0 ? 'Houses, a garden-wall' : '',
      index % 700 === 0 ? 'xylophone' : '',
      `number${index % 40}`,
    ].join(' '),
  }))
  yield* sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at)
    SELECT value ->> 'id', value ->> 'title', 'p', ${author}, 1, value ->> 'updated', value ->> 'archived' FROM json_each(${JSON.stringify(threads)})`
  yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text)
    SELECT 'title:' || (value ->> 'id'), value ->> 'id', 'title', value ->> 'title' FROM json_each(${JSON.stringify(threads)})`
  yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text)
    SELECT value ->> 'id', value ->> 'thread', 'message', value ->> 'text' FROM json_each(${JSON.stringify(entries)})`
})

/** What one statement answered before the search went in pieces: the newest threads' first 1,000 matches, with their text. */
const inOneStatement = (query: string, limit: number, indexed: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const terms = ThreadSearch.queryTerms(query)
    const found = indexed
      ? sql`e.rowid IN (SELECT rowid FROM thread_search_words WHERE thread_search_words MATCH ${terms.map(term => `"${term}"*`).join(' OR ')})`
      : sql.or(terms.map(term => sql`e.text LIKE ${`%${term}%`}`))
    const rows = yield* sql<{
      readonly thread: string
      readonly updated: number
      readonly id: string
      readonly kind: string
      readonly text: string
    }>`SELECT threads.id AS thread, threads.updated_at AS updated, e.id, e.kind, e.text
      FROM thread_search_entries e JOIN threads ON threads.id = e.thread_id
      WHERE ${found} AND threads.archived_at IS NULL
      ORDER BY threads.updated_at DESC, threads.id DESC, e.rowid LIMIT 1000`
    const threads = Map.groupBy(rows, row => row.thread)

    return [...threads]
      .map(([thread, held]) => ({
        thread,
        updated: held[0]?.updated ?? 0,
        matches: held.length,
        best: held.reduce((best, row) => (ThreadSearch.entryScore(row.text, terms) > ThreadSearch.entryScore(best.text, terms) ? row : best)),
      }))
      .toSorted((left, right) => right.matches - left.matches || right.updated - left.updated || (left.thread < right.thread ? -1 : 1))
      .slice(0, limit)
      .map(({ thread, matches, best }) => ({
        thread,
        matches,
        snippet: ThreadSearch.snippet({ text: best.text, words: terms }),
        message: best.kind === 'title' ? undefined : best.id,
      }))
  })

const search = (kernel: KernelShape, query: string, limit = 20) =>
  kernel.invoke(threadsSearch, { query, limit }).pipe(
    withInvocation(alice),
    Effect.map(answer => answer.hits.map(({ thread, matches, snippet, message }) => ({ thread: thread.id, matches, snippet, message }))),
  )

/** Runs `work` and hands each statement it sends to `sent`. */
const watching = <A, E, R>(work: Effect.Effect<A, E, R>, sent: (statement: string) => void) =>
  Effect.provideService(
    work,
    Tracer.Tracer,
    Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        const attribute = span.attribute.bind(span)
        span.attribute = (key, value) => {
          if (key === 'db.query.text' && typeof value === 'string') sent(value)
          attribute(key, value)
        }
        return span
      },
    }),
  )

describe('threads.search in pieces', () => {
  for (const [name, plugin, indexed] of [
    ['with the index', threadsPlugin, true],
    ['without the index', makeThreadsPlugin({ search: 'like' }), false],
  ] as const)
    it.live(`${name} it finds what one statement found, in the same order`, () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([plugin])
        yield* fill
        for (const query of ['common', 'hou', 'common xylophone', 'house garden', 'garden-wall', 'xylophone', 'number7', 'absent']) {
          assert.deepStrictEqual(yield* search(kernel, query), yield* inOneStatement(query, 20, indexed), query)
          assert.deepStrictEqual(yield* search(kernel, query, 2), yield* inOneStatement(query, 2, indexed), `${query}, two threads`)
        }
        assert.strictEqual(
          (yield* inOneStatement('common', 100, indexed)).reduce((sum, hit) => sum + hit.matches, 0),
          1_000,
          'more matches than one search ranks',
        )
      }).pipe(Effect.provide(database)),
    )

  it.live('the messages of one thread come in the order of bm25, also when they are longer than those of other threads', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      yield* fill
      const sql = yield* SqlClient.SqlClient
      const messages = Array.from({ length: 300 }, (_, index) => ({
        id: `long${index}`,
        seq: 10_000 + index,
        text: [
          ...Array.from({ length: 1 + (index % 4) }, () => (index % 3 === 0 ? 'xylophone' : 'lamp')),
          ...Array.from({ length: (index * 37) % 211 }, (__, at) => `word${at}`),
        ].join(' '),
      }))
      yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text)
        SELECT value ->> 'id', 't01', 'message', value ->> 'text' FROM json_each(${JSON.stringify(messages)})`
      yield* sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
        SELECT value ->> 'id', 't01', value ->> 'seq', json_array(json_object('_tag', 'Text', 'text', value ->> 'text')),
          ${JSON.stringify({ id: 'alice', kind: 'human', installation: null })}, NULL, value ->> 'id', 1 FROM json_each(${JSON.stringify(messages)})`
      for (const query of ['xylophone', 'lamp', 'xylophone lamp']) {
        const match = ThreadSearch.queryTerms(query)
          .map(term => `"${term}"*`)
          .join(' OR ')
        const ranked = yield* sql<{ readonly id: string }>`SELECT e.id FROM thread_search_words w JOIN thread_search_entries e ON e.rowid = w.rowid
          WHERE thread_search_words MATCH ${match} AND e.thread_id = 't01' AND e.kind = 'message' ORDER BY bm25(thread_search_words), w.rowid DESC LIMIT 12`
        const answer = yield* kernel.invoke(threadsSearch, { query, thread: 't01' }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          answer.hits.flatMap(hit => hit.messages ?? []).map(message => message.id),
          ranked.map(row => row.id),
          query,
        )
      }
    }).pipe(Effect.provide(database)),
  )

  it.live('no statement both looks a word up and reads text, and a search nobody waits for ends between two', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      yield* fill
      const all: Array<string> = []
      yield* watching(search(kernel, 'common house'), statement => all.push(statement))
      const lookups = all.filter(statement => statement.includes('MATCH'))
      assert.strictEqual(lookups.length, 2, 'one word at a time')
      assert.isTrue(lookups.every(statement => !/\btext\b/u.test(statement)))
      assert.isTrue(all.some(statement => /SELECT .*\btext\b/u.test(statement)))

      const first = yield* Deferred.make<void>()
      const sent: Array<string> = []
      const abandoned = yield* Effect.forkChild(
        watching(search(kernel, 'common house'), statement => {
          sent.push(statement)
          if (statement.includes('MATCH')) Deferred.doneUnsafe(first, Effect.void)
        }),
      )
      yield* Deferred.await(first)
      yield* Fiber.interrupt(abandoned)
      const stopped = sent.length
      assert.isBelow(stopped, all.length)
      assert.lengthOf(
        sent.filter(statement => /SELECT .*\btext\b/u.test(statement)),
        0,
        'it read no text',
      )
      yield* search(kernel, 'xylophone')
      assert.lengthOf(sent, stopped, 'and asks nothing afterwards')
    }).pipe(Effect.provide(database)),
  )

  for (const [name, plugin] of [
    ['with the index', threadsPlugin],
    ['without the index', makeThreadsPlugin({ search: 'like' })],
  ] as const)
    it.live(`${name} one or two letters begin a word of a title and are a whole word of a message, and the answer says so`, () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernelWithBus([plugin])
        const titled = yield* createThread(kernel, { title: 'Der Élan' })
        yield* send(kernel, titled.id, 'nothing')
        const said = yield* createThread(kernel, { title: 'Other' })
        yield* send(kernel, said.id, 'plan D4, el camino')
        const begun = yield* createThread(kernel, { title: 'Third' })
        yield* send(kernel, begun.id, 'elephants 東京都')
        const found = (query: string) =>
          Effect.map(kernel.invoke(threadsSearch, { query }).pipe(withInvocation(alice)), answer => ({
            threads: new Set(answer.hits.map(hit => hit.thread.id)),
            notSearched: answer.notSearched,
          }))

        const note = ['beginnings of words in messages (type three letters)']
        assert.deepStrictEqual(yield* found('el'), { threads: new Set([titled.id, said.id]), notSearched: note })
        assert.deepStrictEqual(yield* found('d4'), { threads: new Set([said.id]), notSearched: note })
        assert.deepStrictEqual(yield* found('ele'), { threads: new Set([begun.id]), notSearched: undefined })
        assert.deepStrictEqual(yield* found('東京'), { threads: new Set([begun.id]), notSearched: undefined }, 'two characters are a word there')
      }).pipe(Effect.provide(database)),
    )
})
