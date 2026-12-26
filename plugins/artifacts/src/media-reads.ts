import type { Migration } from '@notrecode/storage'
import { calmPause } from '@notrecode/storage/calm-pause'
import type { Message, Thread } from '@notrecode/threads/contracts'
import { MessagePages, type ReadPage } from '@notrecode/threads/message-pages'
import { Array, Clock, Duration, Effect, RcMap, Schema, Semaphore } from 'effect'
import { SqlClient } from 'effect/sql'
import { ArtifactStorageFailure } from './contracts.ts'
import { MediaFound, MediaIndex } from './media.ts'

/**
 * How far the media of a thread was read, and what was found up to there, kept across restarts. Messages are only ever
 * added after a thread's newest (an edit forks the thread, and a fork has its own id), so what was read once is not read
 * again. A reading is one reader's: each reads through `messages.list` as itself, with its redaction applied.
 */
export const mediaReadsMigration: Migration = {
  id: '003-artifact-media-reads',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(
      Effect.all([
        // AUTOINCREMENT: a reading that starts over gets a new id, so a step of the one before it can never add to it.
        sql`CREATE TABLE artifact_media_reads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread TEXT NOT NULL,
          reader TEXT NOT NULL,
          mark TEXT NOT NULL,
          read_to INTEGER NOT NULL,
          messages INTEGER NOT NULL,
          turn INTEGER NOT NULL,
          used_at INTEGER NOT NULL,
          UNIQUE (thread, reader)
        )`,
        sql`CREATE INDEX artifact_media_reads_by_use ON artifact_media_reads (used_at)`,
        sql`CREATE TABLE artifact_media_found (
          read_id INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          found TEXT NOT NULL,
          PRIMARY KEY (read_id, seq)
        ) WITHOUT ROWID`,
      ]),
    ),
  ),
}

/** The first step of a reading, the most messages and bytes a step takes, and how long one may hold the server. */
const firstStep = 50
const largestStep = 500
const stepBytes = 1_000_000
const stepMillis = 20
/** The shortest pause between two steps; a longer step is followed by a pause as long as it took. */
const shortestPause = 5

/** A reading nobody opened for this long is dropped, and starts over if someone does. Its use is noted once a day. */
const day = 86_400_000
const keptUnused = 30 * day

const ReadRow = Schema.Struct({
  id: Schema.Int,
  mark: Schema.String,
  read_to: Schema.Int,
  messages: Schema.Int,
  turn: Schema.Int,
  used_at: Schema.Int,
})
type ReadRow = typeof ReadRow.Type

const decodeReads = Schema.decodeUnknownEffect(Schema.Array(ReadRow))
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.Int })))
const FoundJson = Schema.fromJsonString(MediaFound)
const decodeFound = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ found: FoundJson })))
const encodeFound = Schema.encodeEffect(FoundJson)

const storageFailure = (cause: { readonly message: string }) =>
  new ArtifactStorageFailure({
    message: `what was read of a thread's media could not be read or kept: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry',
  })

/** One reading asked for: whose, of which thread, and where it stops when the thread goes on. */
export interface MediaReading<E, R> {
  readonly thread: Thread
  readonly reader: string
  /** What the kept rows depend on beside the messages: when it differs, the thread is read from its start. */
  readonly mark: string
  readonly page: ReadPage<Message, E, R>
  readonly until?: { readonly at?: number | undefined; readonly messages?: number | undefined } | undefined
}

/** How the next step is sized: at most twice the last, and what `stepMillis` lets through at its pace. */
const nextSize = (size: number, took: number) => Math.max(1, Math.min(size * 2, largestStep, Math.floor((size * stepMillis) / Math.max(took, 0.01))))

export const makeMediaReads = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  // One step at a time per thread and reader: two open views wait for the same step and go on from it, neither repeats it.
  const locks = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) })

  const readOf = (asked: { readonly thread: Thread; readonly reader: string }) =>
    Effect.flatMap(
      sql`SELECT id, mark, read_to, messages, turn, used_at FROM artifact_media_reads WHERE thread = ${asked.thread.id} AND reader = ${asked.reader}`,
      decodeReads,
    ).pipe(
      Effect.map(rows => rows[0]),
      Effect.mapError(storageFailure),
    )

  const dropRead = (id: number) =>
    Effect.andThen(sql`DELETE FROM artifact_media_found WHERE read_id = ${id}`, sql`DELETE FROM artifact_media_reads WHERE id = ${id}`)

  /** Moves the reading on and keeps what the step found, together, unless another process moved it first or it is gone. */
  const keep = (input: {
    readonly asked: { readonly thread: Thread; readonly reader: string; readonly mark: string }
    readonly from: ReadRow | undefined
    readonly readTo: number
    readonly messages: ReadonlyArray<Message>
  }) =>
    Effect.gen(function* () {
      const { asked, from, readTo, messages } = input
      const now = yield* Clock.currentTimeMillis
      const live = from?.mark === asked.mark ? from : undefined
      const { found, turn } = MediaIndex.foundIn({ messages, turn: live?.turn ?? 0 })
      if (from !== undefined && live === undefined) yield* dropRead(from.id)
      const moved = yield* Effect.flatMap(
        live === undefined
          ? sql`INSERT INTO artifact_media_reads (thread, reader, mark, read_to, messages, turn, used_at)
              VALUES (${asked.thread.id}, ${asked.reader}, ${asked.mark}, ${readTo}, ${messages.length}, ${turn}, ${now})
              ON CONFLICT (thread, reader) DO NOTHING RETURNING id`
          : sql`UPDATE artifact_media_reads SET read_to = ${readTo}, messages = messages + ${messages.length}, turn = ${turn}, used_at = ${now}
              WHERE id = ${live.id} AND read_to = ${live.read_to} RETURNING id`,
        decodeIds,
      )
      const id = moved[0]?.id
      if (id === undefined || !Array.isReadonlyArrayNonEmpty(found)) return
      const rows = yield* Effect.forEach(found, entry => Effect.map(encodeFound(entry), json => ({ read_id: id, seq: entry.seq, found: json })))
      yield* sql`INSERT INTO artifact_media_found ${sql.insert(rows)}`
    }).pipe(sql.withTransaction, Effect.mapError(storageFailure))

  /** One page after the point the thread was read to. `ended`: no message is left after it. */
  const step = Effect.fn('artifacts media step')(function* <E, R>(asked: MediaReading<E, R>, size: number) {
    const from = yield* readOf(asked)
    const after = from?.mark === asked.mark ? from.read_to : 0
    const [took, page] = yield* Effect.timed(
      MessagePages.upTo(asked.page, {
        query: { thread: asked.thread.id, limit: size, maxBytes: stepBytes },
        atMost: size,
        after: after === 0 ? undefined : after,
        // One page a step, also when its bytes ended it early.
        enough: () => true,
      }),
    )
    const readTo = Math.max(after, page.next ?? 0, page.messages.at(-1)?.seq ?? 0)
    if (readTo > after) yield* keep({ asked, from, readTo, messages: page.messages })
    yield* Effect.annotateCurrentSpan({ thread: asked.thread.id, messages: page.messages.length })

    return { took: Duration.toMillis(took), read: page.messages.length, ended: page.next === null }
  })

  /**
   * Reads on from where the thread was read to, a step at a time with a pause after each, to its end or to `until`, and
   * answers everything found so far. Always takes one step, so a guard that refuses the thread refuses what was kept of it.
   */
  const read = Effect.fn('artifacts media read')(function* <E, R>(asked: MediaReading<E, R>) {
    let size = firstStep
    let messages = 0
    let ended = false
    while (true) {
      const lock = RcMap.get(locks, JSON.stringify([asked.thread.id, asked.reader]))
      const done = yield* Effect.scoped(Effect.flatMap(lock, each => each.withPermit(step(asked, size))))
      messages += done.read
      ended = done.ended
      if (ended || messages >= (asked.until?.messages ?? Infinity)) break
      if ((yield* Clock.currentTimeMillis) >= (asked.until?.at ?? Infinity)) break
      size = nextSize(size, done.took)
      yield* calmPause(Math.max(shortestPause, Math.round(done.took)))
    }
    const kept = yield* readOf(asked)
    if (kept?.mark !== asked.mark) return { found: [], messages: 0, ended }
    const now = yield* Clock.currentTimeMillis
    if (now - kept.used_at > day) yield* Effect.mapError(sql`UPDATE artifact_media_reads SET used_at = ${now} WHERE id = ${kept.id}`, storageFailure)
    const rows = yield* sql`SELECT found FROM artifact_media_found WHERE read_id = ${kept.id} ORDER BY seq`.pipe(
      Effect.flatMap(decodeFound),
      Effect.mapError(storageFailure),
    )

    return { found: rows.map(row => row.found), messages: kept.messages, ended }
  })

  /** Drops what was kept of these threads, for every reader: they were deleted. */
  const forget = (threads: ReadonlyArray<string>) =>
    Effect.forEach(
      threads,
      thread =>
        Effect.andThen(
          sql`DELETE FROM artifact_media_found WHERE read_id IN (SELECT id FROM artifact_media_reads WHERE thread = ${thread})`,
          sql`DELETE FROM artifact_media_reads WHERE thread = ${thread}`,
        ).pipe(sql.withTransaction),
      { discard: true },
    ).pipe(Effect.mapError(storageFailure))

  /** Drops the readings nobody opened for a month, a few at a time. */
  const dropUnused = Effect.gen(function* () {
    const before = (yield* Clock.currentTimeMillis) - keptUnused
    const unused = yield* Effect.flatMap(sql`SELECT id FROM artifact_media_reads WHERE used_at < ${before} ORDER BY used_at LIMIT 200`, decodeIds)
    yield* Effect.forEach(unused, row => dropRead(row.id).pipe(sql.withTransaction), { discard: true })
  }).pipe(Effect.mapError(storageFailure))

  return { read, forget, dropUnused }
})
