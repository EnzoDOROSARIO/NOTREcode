import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Migration } from '@maocode/storage-sqlite'
import type { SqlError } from 'effect/sql/SqlError'
import { type Message, MessagePart, ParticipantRef, type Thread, ThreadArchived, ThreadNotFound, ThreadsStorageFailure } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-threads-messages',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE threads (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            project TEXT,
            created_by TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            archived_at INTEGER
          )`,
          sql`CREATE INDEX threads_by_update ON threads (updated_at DESC)`,
          sql`CREATE TABLE messages (
            id TEXT NOT NULL UNIQUE,
            thread_id TEXT NOT NULL REFERENCES threads(id),
            seq INTEGER NOT NULL,
            parts TEXT NOT NULL,
            author TEXT NOT NULL,
            on_behalf_of TEXT,
            correlation_id TEXT NOT NULL,
            at INTEGER NOT NULL,
            PRIMARY KEY (thread_id, seq)
          )`,
        ]),
      ),
    ),
  },
]

const ParticipantJson = Schema.fromJsonString(ParticipantRef)
const PartsJson = Schema.fromJsonString(Schema.Array(MessagePart))

const ThreadRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  created_by: ParticipantJson,
  created_at: Schema.Number,
  updated_at: Schema.Number,
  archived_at: Schema.NullOr(Schema.Number),
})

const MessageRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  seq: Schema.Number,
  parts: PartsJson,
  author: ParticipantJson,
  on_behalf_of: Schema.NullOr(ParticipantJson),
  correlation_id: Schema.String,
  at: Schema.Number,
})

const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))
const decodeMessages = Schema.decodeUnknownEffect(Schema.Array(MessageRow))
const encodeParticipant = (participant: ParticipantRef) => Effect.mapError(Schema.encodeEffect(ParticipantJson)(participant), storageFailure)
const encodeParts = (parts: ReadonlyArray<MessagePart>) => Effect.mapError(Schema.encodeEffect(PartsJson)(parts), storageFailure)

const toThread = (row: typeof ThreadRow.Type): Thread => ({
  id: row.id,
  title: row.title,
  project: row.project,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
})

const toMessage = (row: typeof MessageRow.Type): Message => ({
  id: row.id,
  thread: row.thread_id,
  seq: row.seq,
  parts: row.parts,
  author: row.author,
  onBehalfOf: row.on_behalf_of,
  correlationId: row.correlation_id,
  at: row.at,
})

const storageFailure = (cause: { readonly message: string }) =>
  new ThreadsStorageFailure({
    message: `threads storage failed: ${cause.message}`,
    hint: 'check that the database file is writable and not held by another process, then retry',
  })

const failStorage = (cause: { readonly message: string }) => Effect.fail(storageFailure(cause))

const threadNotFound = (thread: string) => new ThreadNotFound({ thread, hint: 'check the id; `threads.list` with `includeArchived: true` lists every thread' })

const threadArchived = (thread: string) => new ThreadArchived({ thread, hint: 'archived threads are read-only; `threads.unarchive` restores it' })

const threadColumns = 'id, title, project, created_by, created_at, updated_at, archived_at'
const messageColumns = 'id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at'

interface NewMessage {
  readonly id: string
  readonly thread: string
  readonly parts: ReadonlyArray<MessagePart>
  readonly author: ParticipantRef
  readonly onBehalfOf: ParticipantRef | null
  readonly correlationId: string
  readonly at: number
}

/** SQL for the threads plugin. Errors are the contract's: storage and row-shape failures become `ThreadsStorageFailure`. */
export const makeStore = (sql: SqlClient.SqlClient) => {
  const threadFields = sql.literal(threadColumns)
  const messageFields = sql.literal(messageColumns)
  const oneThread = (thread: string) => (rows: ReadonlyArray<Thread>) => {
    const [first] = rows
    return first ? Effect.succeed(first) : Effect.fail(threadNotFound(thread))
  }
  const threads = (query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
    query.pipe(
      Effect.flatMap(decodeThreads),
      Effect.mapError(storageFailure),
      Effect.map(rows => rows.map(toThread)),
    )
  const messages = (query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) =>
    query.pipe(
      Effect.flatMap(decodeMessages),
      Effect.mapError(storageFailure),
      Effect.map(rows => rows.map(toMessage)),
    )
  const updateThread = (thread: string, query: Effect.Effect<ReadonlyArray<unknown>, SqlError>) => Effect.flatMap(threads(query), oneThread(thread))

  const getThread = (thread: string) => Effect.flatMap(threads(sql`SELECT ${threadFields} FROM threads WHERE id = ${thread}`), oneThread(thread))

  return {
    createThread: (thread: Thread) =>
      Effect.flatMap(
        encodeParticipant(thread.createdBy),
        createdBy =>
          sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at) VALUES (${thread.id}, ${thread.title}, ${thread.project}, ${createdBy}, ${thread.createdAt}, ${thread.updatedAt})`,
      ).pipe(Effect.catchTag('SqlError', failStorage), Effect.as(thread)),

    getThread,

    listThreads: (options: { readonly project?: string; readonly includeArchived?: boolean }) =>
      threads(
        sql`SELECT ${threadFields} FROM threads WHERE ${sql.and([
          ...(options.project === undefined ? [] : [sql`project = ${options.project}`]),
          ...(options.includeArchived === true ? [] : [sql`archived_at IS NULL`]),
        ])} ORDER BY updated_at DESC, rowid DESC`,
      ),

    renameThread: (options: { readonly thread: string; readonly title: string; readonly at: number }) =>
      Effect.gen(function* () {
        const current = yield* getThread(options.thread)
        if (current.archivedAt !== null) return yield* threadArchived(options.thread)
        return yield* updateThread(
          options.thread,
          sql`UPDATE threads SET title = ${options.title}, updated_at = ${options.at} WHERE id = ${options.thread} RETURNING ${threadFields}`,
        )
      }).pipe(sql.withTransaction, Effect.catchTag('SqlError', failStorage)),

    /** `archivedAt: null` unarchives. Archiving twice keeps the first timestamp. */
    setArchived: (options: { readonly thread: string; readonly archivedAt: number | null; readonly at: number }) =>
      updateThread(
        options.thread,
        sql`UPDATE threads SET archived_at = ${options.archivedAt === null ? null : sql`COALESCE(archived_at, ${options.archivedAt})`}, updated_at = ${options.at} WHERE id = ${options.thread} RETURNING ${threadFields}`,
      ),

    /** Assigns the next per-thread seq in the same statement as the insert, so two writers can never share one. */
    appendMessage: (draft: NewMessage) =>
      Effect.gen(function* () {
        const current = yield* getThread(draft.thread)
        if (current.archivedAt !== null) return yield* threadArchived(draft.thread)
        const parts = yield* encodeParts(draft.parts)
        const author = yield* encodeParticipant(draft.author)
        const onBehalfOf = draft.onBehalfOf === null ? null : yield* encodeParticipant(draft.onBehalfOf)
        const [inserted] = yield* messages(
          sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
            SELECT ${draft.id}, ${draft.thread}, COALESCE(MAX(seq), 0) + 1, ${parts}, ${author}, ${onBehalfOf}, ${draft.correlationId}, ${draft.at}
            FROM messages WHERE thread_id = ${draft.thread}
            RETURNING ${messageFields}`,
        )
        const thread = yield* updateThread(draft.thread, sql`UPDATE threads SET updated_at = ${draft.at} WHERE id = ${draft.thread} RETURNING ${threadFields}`)
        if (!inserted) return yield* Effect.die('INSERT … RETURNING returned no row')
        return { message: inserted, thread }
      }).pipe(sql.withTransaction, Effect.catchTag('SqlError', failStorage)),

    listMessages: (options: { readonly thread: string; readonly cursor: number | undefined; readonly order: 'asc' | 'desc'; readonly limit: number }) =>
      messages(
        options.order === 'asc'
          ? sql`SELECT ${messageFields} FROM messages WHERE thread_id = ${options.thread} AND seq > ${options.cursor ?? 0} ORDER BY seq ASC LIMIT ${options.limit}`
          : sql`SELECT ${messageFields} FROM messages WHERE thread_id = ${options.thread} AND seq < ${options.cursor ?? Number.MAX_SAFE_INTEGER} ORDER BY seq DESC LIMIT ${options.limit}`,
      ),
  }
}
