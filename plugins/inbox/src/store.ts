import type { Migration } from '@maocode/storage-sqlite'
import { transaction } from '@maocode/storage-sqlite'
import { Clock, Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { ParticipantRef } from '@maocode/threads/contracts'
import {
  AttentionItem,
  attentionKinds,
  type AttentionKind,
  InboxItemNotFound,
  InboxStorageFailure,
  ItemStatus,
  needsYou,
  NotificationSource,
} from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-inbox-items',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE inbox_items (
            id TEXT PRIMARY KEY,
            participant TEXT NOT NULL,
            participant_id TEXT NOT NULL,
            thread TEXT,
            run_id TEXT,
            kind TEXT NOT NULL,
            needs_you INTEGER NOT NULL,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            url TEXT,
            status TEXT NOT NULL,
            dedupe_key TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          // The inbox list is "needs you first, then newest": one index per filter covers that order.
          sql`CREATE INDEX inbox_items_order ON inbox_items (participant_id, needs_you DESC, created_at DESC, id DESC)`,
          sql`CREATE INDEX inbox_items_unread ON inbox_items (participant_id, status, needs_you DESC, created_at DESC)`,
          sql`CREATE INDEX inbox_items_by_thread ON inbox_items (participant_id, thread, status)`,
          sql`CREATE INDEX inbox_items_by_run ON inbox_items (run_id)`,
          // One row: the change cursor, monotonic across restarts so `inbox.watch` resumes from where it stopped.
          sql`CREATE TABLE inbox_state (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL)`,
          sql`INSERT INTO inbox_state (id, seq) VALUES (1, 0)`,
        ]),
      ),
    ),
  },
  {
    id: '002-inbox-source',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          // JSON `{ kind, id }` of what produced a notification (a process, a command); null for every earlier row.
          sql`ALTER TABLE inbox_items ADD COLUMN source TEXT`,
        ]),
      ),
    ),
  },
]

const ParticipantJson = Schema.fromJsonString(ParticipantRef)
const SourceJson = Schema.fromJsonString(NotificationSource)

const ItemRow = Schema.Struct({
  id: Schema.String,
  participant: ParticipantJson,
  thread: Schema.NullOr(Schema.String),
  run_id: Schema.NullOr(Schema.String),
  kind: Schema.Literals(attentionKinds),
  needs_you: Schema.Number,
  title: Schema.String,
  body: Schema.String,
  url: Schema.NullOr(Schema.String),
  source: Schema.NullOr(SourceJson),
  status: ItemStatus,
  created_at: Schema.Number,
  updated_at: Schema.Number,
})
type ItemRow = typeof ItemRow.Type

const CursorRow = Schema.Struct({ seq: Schema.Number })
const IdRow = Schema.Struct({ id: Schema.String })
const CountRow = Schema.Struct({ kind: Schema.Literals(attentionKinds), total: Schema.Number })

const decodeItems = Schema.decodeUnknownEffect(Schema.Array(ItemRow))
const decodeIds = Schema.decodeUnknownEffect(Schema.Array(IdRow))
const decodeCursor = Schema.decodeUnknownEffect(Schema.Array(CursorRow))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(CountRow))
const encodeParticipant = Schema.encodeEffect(ParticipantJson)
const encodeSource = Schema.encodeEffect(Schema.NullOr(SourceJson))

const columns = 'id, participant, thread, run_id, kind, needs_you, title, body, url, source, status, created_at, updated_at'

const toItem = (row: ItemRow): AttentionItem => ({
  id: row.id,
  participant: row.participant,
  thread: row.thread,
  runId: row.run_id,
  kind: row.kind,
  needsYou: row.needs_you !== 0,
  title: row.title,
  body: row.body,
  url: row.url,
  source: row.source,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const storageFailure = (error: unknown): InboxStorageFailure =>
  error instanceof InboxStorageFailure
    ? error
    : new InboxStorageFailure({
        message: `inbox storage failed: ${String(error)}`,
        hint: 'check that the database file is writable and not held by another process, then retry',
      })

export interface InboxChange {
  readonly item: AttentionItem
  readonly cursor: number
}

export interface InboxRemoval {
  readonly id: string
  readonly cursor: number
}

export interface NewItem {
  readonly item: AttentionItem
  /** Unique per recipient and source, so a repeated observation updates one row instead of adding another. */
  readonly dedupeKey: string
}

export interface ItemFilter {
  readonly participant: string
  readonly status: 'unread' | 'all'
  readonly thread?: string | undefined
}

export interface ListFilter extends ItemFilter {
  readonly limit?: number | undefined
}

/** SQL for the inbox plugin. Every failure is the contract's `InboxStorageFailure`; item rows decode with their Schema. */
export const makeStore = (options: { readonly sql: SqlClient.SqlClient }) => {
  const sql = options.sql

  const atomically = <A, E>(effect: Effect.Effect<A, E>) =>
    transaction(effect).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure))

  /** Like `atomically`, but keeps a typed not-found failure instead of flattening it into a storage failure. */
  const atomicallyTyped = <A, E>(effect: Effect.Effect<A, E>) =>
    transaction(effect).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(error => (error instanceof InboxItemNotFound ? error : storageFailure(error))),
    )

  const nextCursor: Effect.Effect<number, InboxStorageFailure> = Effect.map(
    Effect.mapError(
      Effect.flatMap(sql`UPDATE inbox_state SET seq = seq + 1 WHERE id = 1 RETURNING seq`, rows => decodeCursor(rows)),
      storageFailure,
    ),
    decoded => decoded[0]?.seq ?? 0,
  )

  const currentCursor: Effect.Effect<number, InboxStorageFailure> = Effect.map(
    Effect.mapError(
      Effect.flatMap(sql`SELECT seq FROM inbox_state WHERE id = 1`, rows => decodeCursor(rows)),
      storageFailure,
    ),
    decoded => decoded[0]?.seq ?? 0,
  )

  const where = (filter: ItemFilter) =>
    sql.and([
      sql`participant_id = ${filter.participant}`,
      ...(filter.status === 'unread' ? [sql`status = 'unread'`] : []),
      ...(filter.thread === undefined ? [] : [sql`thread = ${filter.thread}`]),
    ])

  // Insertion order, not the id: two items written in the same millisecond (a fixed clock in a recording) would
  // otherwise be ordered by their random id, so the same session listed differently every run.
  const order = sql.literal('ORDER BY needs_you DESC, created_at DESC, rowid DESC')

  const selectItems = (filter: ListFilter) =>
    Effect.flatMap(
      filter.limit === undefined
        ? sql`SELECT ${sql.literal(columns)} FROM inbox_items WHERE ${where(filter)} ${order}`
        : sql`SELECT ${sql.literal(columns)} FROM inbox_items WHERE ${where(filter)} ${order} LIMIT ${filter.limit}`,
      rows => Effect.map(decodeItems(rows), decoded => decoded.map(toItem)),
    )

  /** Marks one row read and returns it, or undefined when it was already read (or gone). */
  const readOne = (id: string, at: number) =>
    Effect.flatMap(
      sql`UPDATE inbox_items SET status = 'read', updated_at = ${at} WHERE id = ${id} AND status = 'unread'
        RETURNING ${sql.literal(columns)}`,
      rows => Effect.map(decodeItems(rows), decoded => decoded.map(toItem)[0]),
    )

  return {
    /** Rows in the order the inbox screen shows them, one page. */
    list: (filter: ListFilter) => Effect.mapError(selectItems(filter), storageFailure),

    /** The rows and the cursor they reflect, read in one transaction so a watcher can drop every change it already has. */
    snapshot: (filter: ItemFilter) =>
      atomically(
        Effect.gen(function* () {
          const cursor = yield* currentCursor
          const items = yield* selectItems(filter)
          return { items, cursor }
        }),
      ),

    counts: (participant: string) =>
      atomically(
        Effect.gen(function* () {
          const rows = yield* sql`SELECT kind, COUNT(*) AS total FROM inbox_items
            WHERE participant_id = ${participant} AND status = 'unread' GROUP BY kind`
          const decoded = yield* decodeCounts(rows)
          const byKind: Array<{ readonly kind: AttentionKind; readonly unread: number }> = []
          let unread = 0
          let needs = 0
          for (const kind of attentionKinds) {
            const count = decoded.find(row => row.kind === kind)?.total ?? 0
            unread += count
            if (needsYou(kind)) needs += count
            byKind.push({ kind, unread: count })
          }
          return { unread, needsYou: needs, byKind }
        }),
      ),

    /** Every row one run produced, across recipients: the run observer reconciles these when its state changes. */
    itemsForRun: (runId: string) =>
      Effect.mapError(
        Effect.flatMap(sql`SELECT ${sql.literal(columns)} FROM inbox_items WHERE run_id = ${runId} ${order}`, rows =>
          Effect.map(decodeItems(rows), decoded => decoded.map(toItem)),
        ),
        storageFailure,
      ),

    insert: (input: NewItem) =>
      atomically(
        Effect.gen(function* () {
          const participant = yield* encodeParticipant(input.item.participant)
          const source = yield* encodeSource(input.item.source)
          yield* sql`INSERT INTO inbox_items (id, participant, participant_id, thread, run_id, kind, needs_you, title, body, url, source, status, dedupe_key, created_at, updated_at)
            VALUES (${input.item.id}, ${participant}, ${input.item.participant.id}, ${input.item.thread}, ${input.item.runId}, ${input.item.kind}, ${input.item.needsYou ? 1 : 0},
              ${input.item.title}, ${input.item.body}, ${input.item.url}, ${source}, ${input.item.status}, ${input.dedupeKey}, ${input.item.createdAt}, ${input.item.updatedAt})`
          return { item: input.item, cursor: yield* nextCursor }
        }),
      ),

    /** Replaces the mutable fields of one row (state change, mention body refresh). */
    update: (item: AttentionItem) =>
      atomically(
        Effect.gen(function* () {
          const rows = yield* sql`UPDATE inbox_items SET kind = ${item.kind}, needs_you = ${item.needsYou ? 1 : 0}, title = ${item.title},
            body = ${item.body}, url = ${item.url}, status = ${item.status}, updated_at = ${item.updatedAt} WHERE id = ${item.id} RETURNING id`
          const found = yield* decodeIds(rows)
          if (found.length === 0) return undefined
          return { item, cursor: yield* nextCursor }
        }),
      ),

    remove: (id: string) =>
      atomically(
        Effect.gen(function* () {
          const rows = yield* sql`DELETE FROM inbox_items WHERE id = ${id} RETURNING id`
          const found = yield* decodeIds(rows)
          if (found.length === 0) return undefined
          return { id, cursor: yield* nextCursor }
        }),
      ),

    /** Reads items, validates that every id is the participant's, then marks the unread ones read. All or nothing. */
    markRead: (input: { readonly participant: string; readonly ids: ReadonlyArray<string> }) =>
      atomicallyTyped(
        Effect.gen(function* () {
          const ids = [...new Set(input.ids)]
          const rows = yield* sql`SELECT id FROM inbox_items WHERE participant_id = ${input.participant} AND ${sql.in('id', ids)}`
          const found = new Set((yield* decodeIds(rows)).map(row => row.id))
          const missing = ids.filter(id => !found.has(id))
          if (missing.length > 0)
            return yield* new InboxItemNotFound({
              ids: missing,
              hint: 'list the inbox with inbox.list (status "all") and mark the ids it returns; another participant’s ids are not yours to mark',
            })
          const at = yield* Clock.currentTimeMillis
          const items = yield* Effect.forEach(ids, id => readOne(id, at))
          const changes = yield* Effect.forEach(items, item =>
            item === undefined ? Effect.succeed<InboxChange | undefined>(undefined) : Effect.map(nextCursor, cursor => ({ item, cursor })),
          )
          const present = changes.filter((change): change is InboxChange => change !== undefined)
          return { marked: present.length, changes: present }
        }),
      ),

    markAllRead: (input: { readonly participant: string; readonly thread?: string | undefined }) =>
      atomically(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const updated = yield* sql`UPDATE inbox_items SET status = 'read', updated_at = ${at}
            WHERE ${where({ participant: input.participant, status: 'unread', thread: input.thread })}
            RETURNING ${sql.literal(columns)}`
          const items = (yield* decodeItems(updated)).map(toItem)
          const changes = yield* Effect.forEach(items, item => Effect.map(nextCursor, cursor => ({ item, cursor })))
          return { marked: changes.length, changes }
        }),
      ),
  }
}
