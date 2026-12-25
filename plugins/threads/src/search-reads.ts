import { Effect } from 'effect'
import type { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import type { Fragment } from 'effect/sql/Statement'
import { type SearchWord, ThreadSearch } from './search.ts'

/**
 * The reads of `threads.search`, in pieces. SQLite answers a statement in one go and the server does nothing else
 * meanwhile: one statement for a whole search held it for 4.1 s (live, 2026-12-25: 16,000 waits for the disk). So a search
 * asks for one word at a time, ranks on row numbers alone, and reads the text only of the threads it shows. Between two
 * statements other work runs, and a search nobody waits for any more ends there.
 *
 * Measured in verification/bench/thread-search.
 */

/** Matched entries one search ranks at most, those of the most recently updated threads: a bound on a very common word. */
const maxEntries = 1_000

/**
 * What one statement reads at most. A page of row numbers is large because each one collects the words of a beginning
 * again; a page of entries is small because each entry may lie elsewhere on the disk.
 */
const pages = { matches: 20_000, threads: 500, rows: 5_000, entries: 100, scanned: 100, bytes: 250_000 }

/** Characters of one message its rank is counted over: more would hold the server for the length of one message. */
const rankedCharacters = 200_000

/** The weights of FTS5's `bm25`: how fast a repeated word stops counting, and how much a long message loses. */
const bm25 = { k1: 1.2, b: 0.75 }

interface MatchedThread {
  readonly id: string
  readonly updatedAt: number
  readonly entries: ReadonlyArray<number>
}

/** A thread a search found, with the entry its snippet comes from: `message` is absent for the title. */
interface FoundThread {
  readonly thread: string
  readonly matches: number
  readonly text: string
  readonly message?: string | undefined
}

interface EntryText {
  readonly entry: number
  readonly id: string
  readonly kind: string
  readonly text: string
}

/** One text of row numbers instead of a row for each: 20,000 rows take longer to hand over than to find. */
const numbers = (joined: string | null | undefined): ReadonlyArray<number> => (joined === null || joined === undefined ? [] : joined.split(',').map(Number))

/** Which entries match, one byte per row number: a `Set` of 170,000 numbers takes longer to fill than the index to answer. */
class Marks {
  private readonly held: Uint8Array
  size = 0

  constructor(newest: number) {
    this.held = new Uint8Array(newest + 1)
  }

  readonly add = (entry: number): void => {
    // An entry written since the search began is not in it.
    if (entry >= this.held.length || this.held[entry] === 1) return
    this.held[entry] = 1
    this.size++
  }

  readonly has = (entry: number): boolean => this.held[entry] === 1

  entries(): ReadonlyArray<number> {
    const entries: Array<number> = []
    for (let entry = this.held.indexOf(1); entry >= 0; entry = this.held.indexOf(1, entry + 1)) entries.push(entry)
    return entries
  }
}

/**
 * What FTS5 keeps for `bm25` in the first row of its data: the number of entries, then the words of the one column, each a
 * SQLite varint (seven bits a byte, highest first). To count them would read every entry.
 */
const indexTotals = (block: Uint8Array | undefined) => {
  const values: Array<number> = []
  let value = 0
  for (const byte of block ?? []) {
    value = value * 128 + (byte & 127)
    if (byte < 128) {
      values.push(value)
      value = 0
    }
  }

  return { entries: values[0] ?? 0, words: values[1] ?? 0 }
}

const chunksOf = <A>(values: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size))

export const makeSearchReads = (options: { readonly sql: SqlClient.SqlClient; readonly titleEntryId: (thread: string) => string }) => {
  const { sql, titleEntryId } = options

  const newestEntry = Effect.map(
    sql<{ readonly entry: number | null }>`SELECT max(rowid) AS entry FROM thread_search_entries`,
    ([newest]) => newest?.entry ?? 0,
  )

  /** Every entry that holds `word`, a page at a time. */
  const eachMatch = (word: SearchWord, take: (entries: ReadonlyArray<number>) => void) =>
    Effect.gen(function* () {
      for (let after = 0; ;) {
        const [page] = yield* sql<{ readonly entries: string | null }>`SELECT group_concat(entry) AS entries FROM (
          SELECT rowid AS entry FROM thread_search_words WHERE thread_search_words MATCH ${word.match} AND rowid > ${after} ORDER BY rowid LIMIT ${pages.matches})`
        yield* Effect.yieldNow
        const entries = numbers(page?.entries)
        take(entries)
        yield* Effect.yieldNow
        if (entries.length < pages.matches) return
        after = entries.at(-1) ?? after
      }
    })

  /** Every entry of one thread, a page at a time, from its index alone. */
  const entriesOf = (thread: string, keep: (entry: number) => boolean) =>
    Effect.gen(function* () {
      const kept: Array<number> = []
      for (let after = 0; ;) {
        const [page] = yield* sql<{ readonly entries: string | null }>`SELECT group_concat(entry) AS entries FROM (
          SELECT rowid AS entry FROM thread_search_entries WHERE thread_id = ${thread} AND rowid > ${after} ORDER BY rowid LIMIT ${pages.rows})`
        const entries = numbers(page?.entries)
        for (const entry of entries) if (keep(entry)) kept.push(entry)
        yield* Effect.yieldNow
        if (entries.length < pages.rows) return kept
        after = entries.at(-1) ?? after
      }
    })

  /** Without the index: the entries of one thread whose text holds a word, read a page at a time until `room` are found. */
  const scannedOf = (thread: string, words: ReadonlyArray<SearchWord>, room: number) =>
    Effect.gen(function* () {
      const kept: Array<number> = []
      // A word of one or two letters stands alone, here as in the index: `lower` and the class know ASCII letters only.
      const holds = sql.or(
        words.map(word =>
          word.short
            ? sql`lower(' ' || text || ' ') GLOB ${`*[^a-z0-9]${word.text}[^a-z0-9]*`}`
            : sql`text LIKE ${ThreadSearch.likePattern(word.text)} ESCAPE '\\'`,
        ),
      )
      for (let after = 0; ;) {
        const page = yield* sql<{ readonly entry: number; readonly held: number }>`SELECT rowid AS entry, ${holds} AS held
          FROM thread_search_entries WHERE thread_id = ${thread} AND rowid > ${after} ORDER BY rowid LIMIT ${pages.scanned}`
        for (const row of page) if (row.held === 1) kept.push(row.entry)
        yield* Effect.yieldNow
        if (page.length < pages.scanned || kept.length >= room) return kept
        after = page.at(-1)?.entry ?? after
      }
    })

  /** The threads `filter` keeps, most recently updated first, a page at a time, until `visit` answers `false`. */
  const eachThread = (
    filter: Fragment,
    visit: (page: ReadonlyArray<{ readonly id: string; readonly title: string; readonly updatedAt: number }>) => Effect.Effect<boolean, SqlError>,
  ) =>
    Effect.gen(function* () {
      let after = { updatedAt: Number.MAX_SAFE_INTEGER, id: '' }
      while (true) {
        const page = yield* sql<{
          readonly id: string
          readonly title: string
          readonly updatedAt: number
        }>`SELECT id, title, updated_at AS updatedAt FROM threads
          WHERE ${filter} AND (updated_at, id) < (${after.updatedAt}, ${after.id}) ORDER BY updated_at DESC, id DESC LIMIT ${pages.threads}`
        yield* Effect.yieldNow
        const last = page.at(-1)
        if (last === undefined || !(yield* visit(page)) || page.length < pages.threads) return
        after = last
      }
    })

  /** The title entries that hold the beginning of a word of one or two letters, which the index is not asked for. */
  const titlesWith = (filter: Fragment, words: ReadonlyArray<SearchWord>) =>
    Effect.gen(function* () {
      const found: Array<number> = []
      yield* eachThread(filter, page =>
        Effect.gen(function* () {
          const ids = page.flatMap(thread => {
            const tokens = ThreadSearch.tokens(thread.title)
            return words.some(word => ThreadSearch.occurrences(tokens, { ...word, short: false }) > 0) ? [titleEntryId(thread.id)] : []
          })
          for (const chunk of chunksOf(ids, pages.entries)) {
            const rows = yield* sql<{ readonly entry: number }>`SELECT rowid AS entry FROM thread_search_entries WHERE ${sql.in('id', chunk)}`
            for (const row of rows) found.push(row.entry)
            yield* Effect.yieldNow
          }

          return true
        }),
      )

      return found
    })

  /** The threads of a few matches: their entries name them, so no other thread is looked at. */
  const threadsOfFew = (filter: Fragment, matched: Marks) =>
    Effect.gen(function* () {
      const byThread = new Map<string, Array<number>>()
      for (const chunk of chunksOf(matched.entries(), pages.entries)) {
        const rows = yield* sql<{ readonly entry: number; readonly thread: string }>`SELECT rowid AS entry, thread_id AS thread
          FROM thread_search_entries WHERE ${sql.in('rowid', chunk)} ORDER BY rowid`
        for (const { entry, thread } of rows) {
          const entries = byThread.get(thread)
          if (entries === undefined) byThread.set(thread, [entry])
          else entries.push(entry)
        }
        yield* Effect.yieldNow
      }
      const threads: Array<MatchedThread> = []
      for (const chunk of chunksOf([...byThread.keys()], pages.entries)) {
        const rows = yield* sql<{
          readonly id: string
          readonly updatedAt: number
        }>`SELECT id, updated_at AS updatedAt FROM threads WHERE ${filter} AND ${sql.in('id', chunk)}`
        for (const row of rows) threads.push({ ...row, entries: byThread.get(row.id) ?? [] })
        yield* Effect.yieldNow
      }

      return threads
    })

  /** The threads of many matches, most recently updated first, until `maxEntries` are found. */
  const threadsOfMany = (filter: Fragment, matchesOf: (thread: string, room: number) => Effect.Effect<ReadonlyArray<number>, SqlError>) =>
    Effect.gen(function* () {
      const threads = new Map<string, MatchedThread>()
      let room = maxEntries
      yield* eachThread(filter, page =>
        Effect.gen(function* () {
          for (const { id, updatedAt } of page) {
            // A thread written meanwhile may come twice: its first place counts.
            if (threads.has(id)) continue
            const entries = (yield* matchesOf(id, room)).slice(0, room)
            if (entries.length === 0) continue
            threads.set(id, { id, updatedAt, entries })
            room -= entries.length
            if (room === 0) return false
          }

          return true
        }),
      )

      return [...threads.values()]
    })

  /** The text of these entries, a few or one large one at a time. */
  const eachText = (entries: ReadonlyArray<number>, take: (texts: ReadonlyArray<EntryText>) => void) =>
    Effect.gen(function* () {
      const read = (chunk: ReadonlyArray<number>) =>
        Effect.gen(function* () {
          if (chunk.length === 0) return
          take(yield* sql<EntryText>`SELECT rowid AS entry, id, kind, text FROM thread_search_entries WHERE ${sql.in('rowid', chunk)} ORDER BY rowid`)
          yield* Effect.yieldNow
        })
      for (const chunk of chunksOf(entries, pages.entries)) {
        // `octet_length` knows a text's size without reading it.
        const sizes = yield* sql<{ readonly entry: number; readonly bytes: number }>`SELECT rowid AS entry, octet_length(text) AS bytes
          FROM thread_search_entries WHERE ${sql.in('rowid', chunk)} ORDER BY rowid`
        yield* Effect.yieldNow
        let batch: Array<number> = []
        let bytes = 0
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one text page at a time is the point: other work runs between two.
        for (const size of sizes) {
          if (bytes + size.bytes > pages.bytes) {
            yield* read(batch)
            batch = []
            bytes = 0
          }
          batch.push(size.entry)
          bytes += size.bytes
        }
        yield* read(batch)
      }
    })

  return {
    /**
     * The threads that hold a word of the query, best first: more matched entries win, then the most recently updated
     * thread, then the id. The snippet comes from the entry that repeats the words most.
     */
    threads: (input: {
      readonly terms: ReadonlyArray<string>
      readonly words: ReadonlyArray<SearchWord>
      readonly indexed: boolean
      readonly filter: Fragment
      readonly limit: number
    }) =>
      Effect.gen(function* () {
        const { words, filter } = input
        const short = words.filter(word => word.short)
        const matched = new Marks(yield* newestEntry)
        if (short.length > 0) for (const entry of yield* titlesWith(filter, short)) matched.add(entry)
        if (input.indexed)
          for (const word of words)
            yield* eachMatch(word, entries => {
              for (const entry of entries) matched.add(entry)
            })
        const threads = !input.indexed
          ? yield* threadsOfMany(filter, (thread, room) =>
              Effect.gen(function* () {
                const scanned = yield* scannedOf(thread, words, room)
                if (matched.size === 0) return scanned
                const titled = yield* entriesOf(thread, entry => matched.has(entry))

                return [...new Set([...titled, ...scanned])].toSorted((left, right) => left - right)
              }),
            )
          : matched.size <= maxEntries
            ? yield* threadsOfFew(filter, matched)
            : yield* threadsOfMany(filter, thread => entriesOf(thread, entry => matched.has(entry)))
        const best = threads
          .toSorted(
            (left, right) =>
              right.entries.length - left.entries.length || right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
          )
          .slice(0, input.limit)

        return yield* Effect.forEach(
          best,
          thread =>
            Effect.gen(function* () {
              let found: { readonly score: number; readonly row: EntryText } | undefined
              yield* eachText(thread.entries, rows => {
                for (const row of rows) {
                  const score = ThreadSearch.entryScore(row.text, input.terms)
                  if (found === undefined || score > found.score) found = { score, row }
                }
              })
              if (found === undefined) return []
              const { kind, id, text } = found.row

              return [{ thread: thread.id, matches: thread.entries.length, text, ...(kind === 'title' ? {} : { message: id }) } satisfies FoundThread]
            }),
          { concurrency: 1 },
        ).pipe(Effect.map(found => found.flat()))
      }),

    /**
     * The messages of one thread that hold a word of the query, best first as FTS5's `bm25` ranks them: rare words first,
     * then those that repeat a word, then the newest. `bm25` itself reads a word's whole list twice in one statement.
     */
    messages: (input: { readonly thread: string; readonly words: ReadonlyArray<SearchWord>; readonly limit: number }) =>
      Effect.gen(function* () {
        const [title] = yield* sql<{ readonly entry: number }>`SELECT rowid AS entry FROM thread_search_entries WHERE id = ${titleEntryId(input.thread)}`
        const inThread = new Marks(yield* newestEntry)
        const [data] = yield* sql<{ readonly block: Uint8Array }>`SELECT block FROM thread_search_words_data WHERE id = 1`
        const totals = indexTotals(data?.block)
        const usual = Math.max(1, totals.words / Math.max(1, totals.entries))
        for (const entry of yield* entriesOf(input.thread, entry => entry !== title?.entry)) inThread.add(entry)
        const weights = new Map<number, number>()
        const words: Array<{ readonly word: SearchWord; readonly weight: number }> = []
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one word at a time is the point: other work runs between two.
        for (const word of input.words) {
          const held: Array<number> = []
          let everywhere = 0
          yield* eachMatch(word, entries => {
            everywhere += entries.length
            for (const entry of entries) if (inThread.has(entry)) held.push(entry)
          })
          const weight = Math.max(1e-6, Math.log((totals.entries - everywhere + 0.5) / (everywhere + 0.5)))
          words.push({ word, weight })
          for (const entry of held) weights.set(entry, (weights.get(entry) ?? 0) + weight)
        }
        const candidates = [...weights].toSorted((left, right) => right[1] - left[1] || right[0] - left[0]).slice(0, maxEntries)
        const counted: Array<{ readonly entry: number; readonly id: string; readonly length: number; readonly times: ReadonlyArray<number> }> = []
        yield* eachText(
          candidates.map(([entry]) => entry),
          rows => {
            for (const { entry, id, text } of rows) {
              const tokens = ThreadSearch.tokens(text.slice(0, rankedCharacters))
              counted.push({ entry, id, length: tokens.length, times: words.map(({ word }) => ThreadSearch.occurrences(tokens, word)) })
            }
          },
        )
        const score = (message: (typeof counted)[number]) =>
          words.reduce((sum, { weight }, index) => {
            const times = message.times[index] ?? 0
            return sum + (weight * times * (bm25.k1 + 1)) / (times + bm25.k1 * (1 - bm25.b + (bm25.b * message.length) / usual))
          }, 0)
        const best = counted
          .map(message => ({ id: message.id, entry: message.entry, score: score(message) }))
          .toSorted((left, right) => right.score - left.score || right.entry - left.entry)
          .slice(0, input.limit)

        return { ids: best.map(message => message.id), matches: weights.size }
      }),
  }
}
