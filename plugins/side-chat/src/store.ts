import { Effect, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import { SideChatFailure } from './contracts.ts'

const RecordRow = Schema.Struct({
  parent_thread: Schema.String,
  side_thread: Schema.String,
  created_at: Schema.Int,
  parent_seq: Schema.Int,
})
const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(RecordRow))
const InsertedRow = Schema.Struct({ side_thread: Schema.String })
const decodeInserted = Schema.decodeUnknownEffect(Schema.Array(InsertedRow))

/** One parent's side chat: the child thread it opens, and the newest parent seq it has read. */
export interface SideChatRecord {
  readonly parentThread: string
  readonly sideThread: string
  readonly createdAt: number
  readonly parentSeq: number
}

export interface SideChatStore {
  /** The side chat of a parent, when it was opened before. */
  readonly of: (parentThread: string) => Effect.Effect<SideChatRecord | undefined, SideChatFailure>
  /** The parent a side thread belongs to, when it is a side chat at all. */
  readonly parentOf: (sideThread: string) => Effect.Effect<string | undefined, SideChatFailure>
  /** Record a new side chat; the parent has one, so a second insert for it keeps the first. */
  readonly record: (input: { readonly parentThread: string; readonly sideThread: string; readonly at: number }) => Effect.Effect<void, SideChatFailure>
  /** Forget the side chats of these threads: each one was purged, as the parent or as the child. */
  readonly forget: (threads: ReadonlyArray<string>) => Effect.Effect<void, SideChatFailure>
  /** Note how much of the parent transcript the side chat has read: the parentSeq a caller sees. */
  readonly markRead: (input: { readonly parentThread: string; readonly seq: number }) => Effect.Effect<void, SideChatFailure>
}

const failure = (what: string) => (cause: unknown) =>
  new SideChatFailure({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database (`mao doctor`), then retry.' })

const toRecord = (row: Schema.Schema.Type<typeof RecordRow>): SideChatRecord => ({
  parentThread: row.parent_thread,
  sideThread: row.side_thread,
  createdAt: row.created_at,
  parentSeq: row.parent_seq,
})

const selectRecords = (sql: SqlClient.SqlClient, parentThread: string) =>
  Effect.flatMap(sql`SELECT parent_thread, side_thread, created_at, parent_seq FROM side_chats WHERE parent_thread = ${parentThread}`, decodeRecords)

/** The side chats this plugin owns; no other plugin reads this table. */
export const makeSideChatStore = (sql: SqlClient.SqlClient): SideChatStore => ({
  of: parentThread =>
    selectRecords(sql, parentThread).pipe(
      Effect.map(rows => rows.map(toRecord)[0]),
      Effect.mapError(failure('read the side chat')),
    ),
  parentOf: sideThread =>
    Effect.flatMap(sql`SELECT parent_thread, side_thread, created_at, parent_seq FROM side_chats WHERE side_thread = ${sideThread}`, decodeRecords).pipe(
      Effect.map(rows => rows.map(toRecord)[0]?.parentThread),
      Effect.mapError(failure('read the side chat’s parent')),
    ),
  record: input =>
    Effect.flatMap(
      sql`INSERT INTO side_chats (parent_thread, side_thread, created_at, parent_seq) VALUES (${input.parentThread}, ${input.sideThread}, ${input.at}, 0)
          ON CONFLICT (parent_thread) DO UPDATE SET side_thread = side_chats.side_thread RETURNING side_thread`,
      decodeInserted,
    ).pipe(Effect.asVoid, Effect.mapError(failure('record the side chat'))),
  forget: threads =>
    threads.length === 0
      ? Effect.void
      : sql`DELETE FROM side_chats WHERE ${sql.in('parent_thread', threads)} OR ${sql.in('side_thread', threads)}`.pipe(
          Effect.asVoid,
          Effect.mapError(failure('forget the side chat')),
        ),
  markRead: input =>
    sql`UPDATE side_chats SET parent_seq = MAX(parent_seq, ${input.seq}) WHERE parent_thread = ${input.parentThread}`.pipe(
      Effect.asVoid,
      Effect.mapError(failure('note the side chat’s read position')),
    ),
})
