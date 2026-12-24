import type { MessagePart, Thread, ThreadSearchHit } from './contracts.ts'
import { Array, Effect } from 'effect'
import type { SqlClient } from 'effect/sql'

/** A thread and one searchable entry (its title or the text of one of its messages). */
export interface SearchRow {
  readonly thread: Thread
  readonly text: string
}

/** How many matched entries one query reads at most: a bound on a pathological query, never on normal search. */
export const maxSearchEntries = 1_000

/** Cap on query words in the FTS expression, mirroring the memory plugin: a long query stays cheap. */
const maxQueryWords = 24

/** Messages one backfill step reads: a few milliseconds warm, so each step leaves the event loop quickly. */
const backfillChunkRows = 2_000

/** Rows one repair step reads, and ids one repair statement names. */
const repairChunkRows = 500

/** How far the watermark moves before a start with nothing to index writes it anyway. */
const watermarkSaveRows = 20_000

/** Maintenance of the search index: created at setup, filled and checked by a server once it answers. */
export class ThreadSearchIndex {
  /**
   * Whether the FTS5 index can be used. The first start creates and fills it; every later one only asks whether this
   * SQLite build opens it, and reads none of its rows: a one-shot command pays for each row read here. A failure returns
   * `false` (search then uses LIKE) rather than making the plugin unusable.
   */
  static prepare(sql: SqlClient.SqlClient) {
    const existing = sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'threads_search_fts'`
    return Effect.gen(function* () {
      if ((yield* existing).length > 0) {
        yield* sql`SELECT 1 FROM threads_search_fts WHERE rowid = 0`
        return true
      }
      yield* Effect.gen(function* () {
        // Another process may have created it while this one waited for the write lock.
        if ((yield* existing).length > 0) return
        yield* sql`CREATE VIRTUAL TABLE threads_search_fts USING fts5(entry_id UNINDEXED, thread_id UNINDEXED, kind UNINDEXED, text)`
        // whole-table-read: it fills a new index, once per database.
        yield* sql`INSERT INTO threads_search_fts (entry_id, thread_id, kind, text) SELECT id, thread_id, kind, text FROM thread_search_entries`
      }).pipe(sql.withTransaction)

      return true
    }).pipe(Effect.catchTag('SqlError', () => Effect.succeed(false)))
  }

  /**
   * Repairs an index that differs from its entries: a row whose entry is gone, an entry without a row (text written while
   * the index could not be opened). It reads both tables once, in steps that leave the event loop between them, so only a
   * server runs it. Every writer writes both tables in one transaction, so the entries there at the first step have
   * their row by then, and what is written during the walk is left alone.
   */
  static repair(sql: SqlClient.SqlClient) {
    return Effect.gen(function* () {
      const [newest] = yield* sql<{ last: number | null }>`SELECT max(rowid) AS last FROM thread_search_entries`
      const indexed = new Set<string>()
      let row = 0
      while (true) {
        const rows = yield* sql<{ rowid: number; entry_id: string; orphan: number }>`SELECT rowid, entry_id,
            NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE id = entry_id) AS orphan
          FROM threads_search_fts WHERE rowid > ${row} ORDER BY rowid LIMIT ${repairChunkRows}`
        const last = rows.at(-1)
        if (last === undefined) break
        for (const each of rows) indexed.add(each.entry_id)
        const orphans = rows.filter(each => each.orphan === 1)
        if (orphans.length > 0)
          yield* sql`DELETE FROM threads_search_fts WHERE ${sql.in(
            'rowid',
            orphans.map(each => each.rowid),
          )} AND NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE id = entry_id)`
        row = last.rowid
        yield* Effect.yieldNow
      }
      const missing: globalThis.Array<string> = []
      let entry = 0
      while (true) {
        const rows = yield* sql<{ rowid: number; id: string }>`SELECT rowid, id FROM thread_search_entries
          WHERE rowid > ${entry} AND rowid <= ${newest?.last ?? 0} ORDER BY rowid LIMIT ${repairChunkRows}`
        const last = rows.at(-1)
        if (last === undefined) break
        for (const each of rows) if (!indexed.has(each.id)) missing.push(each.id)
        entry = last.rowid
        yield* Effect.yieldNow
      }
      yield* Effect.forEach(
        Array.chunksOf(missing, repairChunkRows),
        // The index is asked again inside the transaction: an entry written over a purged one during the walk has its row.
        // whole-table-read: the repair asks the index again, only for entries it found missing.
        ids => sql`INSERT INTO threads_search_fts (entry_id, thread_id, kind, text)
          SELECT id, thread_id, kind, text FROM thread_search_entries
          WHERE ${sql.in('id', ids)} AND id NOT IN (SELECT entry_id FROM threads_search_fts)`,
        { discard: true },
      )
    }).pipe(Effect.withSpan('threads search-index repair'))
  }

  /**
   * Fills the entries a row written outside this plugin misses (a database migrated from 001, or a thread adopted by
   * the federation mirror, which writes thread rows directly), in the FTS index too. It reads before each insert, so a normal database does
   * no work and takes no write lock: an insert of nothing still waits behind another process's transaction, which
   * stalled every one-shot command while a `notre serve` started (apps/cli/test/boot-behind-writer.test.ts).
   *
   * Messages are checked in rowid chunks from a stored watermark, so a start reads only what arrived since the last one:
   * one scan of every message took 0.9 s warm and 20-26 s cold on the owner's database (2026-12-19). The watermark is
   * written with the entries it covers, or alone once it has moved far enough to be worth a write lock.
   */
  static backfill(input: { readonly sql: SqlClient.SqlClient; readonly fullTextSearch: boolean }) {
    const sql = input.sql
    const unindexedIn = (after: number, upTo: number) => sql`SELECT m.id, m.thread_id, 'message', group_concat(json_extract(part.value, '$.text'), ' ')
      FROM messages m, json_each(m.parts) part
      WHERE m.rowid > ${after} AND m.rowid <= ${upTo} AND json_extract(part.value, '$._tag') = 'Text'
        AND NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE thread_search_entries.id = m.id)
      GROUP BY m.id`
    // whole-table-read: every title is compared with the index once per start.
    const untitledEntries = sql`SELECT 'title:' || threads.id, threads.id, 'title', threads.title FROM threads
      WHERE NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE thread_search_entries.id = 'title:' || threads.id)`
    const saveWatermark = (rowid: number) =>
      sql`INSERT INTO thread_search_backfill (source, last_rowid) VALUES ('messages', ${rowid})
        ON CONFLICT (source) DO UPDATE SET last_rowid = excluded.last_rowid`
    const indexRange = (after: number, upTo: number) =>
      Effect.gen(function* () {
        if (input.fullTextSearch) yield* sql`INSERT INTO threads_search_fts (entry_id, thread_id, kind, text) ${unindexedIn(after, upTo)}`
        yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text) ${unindexedIn(after, upTo)}`
        yield* saveWatermark(upTo)
      }).pipe(sql.withTransaction)

    return Effect.gen(function* () {
      // whole-table-read: every title is compared with the index once per start.
      const untitled = yield* sql`SELECT 1 FROM threads
        WHERE NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE thread_search_entries.id = 'title:' || threads.id) LIMIT 1`
      if (untitled.length > 0)
        yield* Effect.gen(function* () {
          // whole-table-read: only when a title is missing from the index.
          if (input.fullTextSearch) yield* sql`INSERT INTO threads_search_fts (entry_id, thread_id, kind, text) ${untitledEntries}`
          // whole-table-read: only when a title is missing from the index.
          yield* sql`INSERT INTO thread_search_entries (id, thread_id, kind, text) ${untitledEntries}`
        }).pipe(sql.withTransaction)

      const [stored] = yield* sql<{ last_rowid: number }>`SELECT last_rowid FROM thread_search_backfill WHERE source = 'messages'`
      let saved = stored?.last_rowid ?? 0
      let checked = saved
      while (true) {
        const [chunk] = yield* sql<{ up_to: number | null }>`SELECT max(rowid) AS up_to
          FROM (SELECT rowid FROM messages WHERE rowid > ${checked} ORDER BY rowid LIMIT ${backfillChunkRows})`
        const upTo = chunk?.up_to
        if (upTo === undefined || upTo === null) break
        const missing = yield* sql`SELECT 1 FROM messages m
          WHERE m.rowid > ${checked} AND m.rowid <= ${upTo}
            AND NOT EXISTS (SELECT 1 FROM thread_search_entries WHERE thread_search_entries.id = m.id)
            AND EXISTS (SELECT 1 FROM json_each(m.parts) part WHERE json_extract(part.value, '$._tag') = 'Text') LIMIT 1`
        if (missing.length > 0) {
          yield* indexRange(checked, upTo)
          saved = upTo
        }
        checked = upTo
        yield* Effect.yieldNow
      }
      if (checked - saved >= watermarkSaveRows) yield* saveWatermark(checked)
    })
  }
}

const wordPattern = /[\p{L}\p{N}]+(?:[._:/-][\p{L}\p{N}]+)*/gu

const wordsOf = (value: string): ReadonlyArray<string> => value.toLowerCase().match(wordPattern) ?? []

/** Every word of a term, so `memory.note` matches a title that says `memory note` too. */
const expandedWords = (terms: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(terms.flatMap(term => wordsOf(term)))]

/** One term as a LIKE pattern, escaping the wildcards so a literal `%` stays literal. */
const likePattern = (term: string): string => `%${term.replace(/[\\%_]/g, match => `\\${match}`)}%`

const occurrences = (haystack: string, needle: string): number => {
  if (needle.length === 0) return 0
  let found = 0
  let index = haystack.indexOf(needle)
  while (index >= 0) {
    found++
    index = haystack.indexOf(needle, index + needle.length)
  }
  return found
}

/** How strongly one entry matches the query: occurrences of any query word, used to pick the snippet. */
const entryScore = (text: string, words: ReadonlyArray<string>): number => {
  const haystack = text.toLowerCase()
  return words.reduce((total, word) => total + occurrences(haystack, word), 0)
}

/** Query parsing, snippets and ranking shared by the FTS5 path and the LIKE fallback. */
export class ThreadSearch {
  /**
   * The thread a pasted query may name, as Linear's ⌘K jumps to a pasted issue id or URL: the `thread` of a link to a
   * page (`…/?thread=<id>`), or the query itself when it is one word (a whole id or the prefix a list shows).
   * Undefined for text with spaces, which only full-text search reads.
   */
  static namedThread(query: string): string | undefined {
    const linked = URL.parse(query)?.searchParams.get('thread')
    if (linked !== undefined && linked !== null && linked !== '') return linked
    return /^\S+$/u.test(query) ? query : undefined
  }

  /** The terms a query searches for: lowercased words, identifiers kept whole, deduplicated. */
  static queryTerms(query: string): ReadonlyArray<string> {
    return [...new Set(wordsOf(query))]
  }

  /**
   * The query as an FTS5 OR expression of prefix phrases, so a word still being typed (`logi`) finds `login`: search
   * as you type, like the LIKE fallback's substrings. BM25 then ranks entries matching more words first. Undefined when
   * the query has no word at all (punctuation only), which searches nothing.
   */
  static ftsMatchExpression(terms: ReadonlyArray<string>): string | undefined {
    const words = [...new Set(terms.flatMap(term => [term, ...wordsOf(term)]))].slice(0, maxQueryWords)
    if (words.length === 0) return undefined
    return words.map(word => `${ThreadSearch.ftsPhrase(word)}*`).join(' OR ')
  }

  /** Text as one FTS5 phrase: its words in that order, whatever quotes or operators it holds. Without a word it matches nothing. */
  static ftsPhrase(text: string): string {
    return `"${text.replaceAll('"', '""')}"`
  }

  static likePattern(term: string): string {
    return likePattern(term)
  }

  /** The text of a message's `Text` parts, as one entry; non-text parts are not searchable. */
  static textOfParts(parts: ReadonlyArray<MessagePart>): string {
    return parts
      .filter((part): part is Extract<MessagePart, { _tag: 'Text' }> => part._tag === 'Text')
      .map(part => part.text)
      .join(' ')
  }

  /** One line, trimmed to a window around the first matched word, with ellipses where it was cut. */
  static snippet(options: { readonly text: string; readonly words: ReadonlyArray<string>; readonly maxLength?: number }): string {
    const maxLength = options.maxLength ?? 160
    const text = options.text.replace(/\s+/g, ' ').trim()
    const lower = text.toLowerCase()
    const firstMatch = options.words.reduce((earliest, word) => {
      const index = lower.indexOf(word)
      if (index < 0) return earliest
      return earliest < 0 ? index : Math.min(earliest, index)
    }, -1)
    const start = firstMatch > 60 ? firstMatch - 60 : 0
    const end = Math.min(text.length, start + maxLength)
    const body = text.slice(start, end)
    return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
  }

  /**
   * Groups matched entries per thread, best first: more matched entries win, then the most recently updated thread,
   * then the id, so a repeated query returns the same order. The snippet comes from the entry with the most hits.
   */
  static rankHits(options: {
    readonly rows: ReadonlyArray<SearchRow>
    readonly terms: ReadonlyArray<string>
    readonly limit: number
  }): ReadonlyArray<ThreadSearchHit> {
    const words = expandedWords(options.terms)
    const grouped = new Map<string, { thread: Thread; matches: number; bestText: string; bestScore: number }>()
    for (const row of options.rows) {
      const score = entryScore(row.text, words)
      const current = grouped.get(row.thread.id)
      if (current === undefined) {
        grouped.set(row.thread.id, { thread: row.thread, matches: 1, bestText: row.text, bestScore: score })
        continue
      }
      current.matches++
      if (score > current.bestScore) {
        current.bestText = row.text
        current.bestScore = score
      }
    }
    return [...grouped.values()]
      .sort(
        (left, right) =>
          right.matches - left.matches ||
          right.thread.updatedAt - left.thread.updatedAt ||
          (left.thread.id < right.thread.id ? -1 : left.thread.id > right.thread.id ? 1 : 0),
      )
      .slice(0, options.limit)
      .map(hit => ({ thread: hit.thread, snippet: ThreadSearch.snippet({ text: hit.bestText, words }), matches: hit.matches }))
  }
}
