import type { Message, Thread } from '@notrecode/threads/contracts'
import { MessagePart, ParticipantRef, ThreadFork, ThreadImport } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { FederationStorageFailure } from './contracts.ts'
import { rowFailure, storageFailure } from './storage-errors.ts'

/**
 * Reads and writes the `threads` and `messages` rows one installation already owns, for hosting moves only.
 *
 * This is a deliberate narrow coupling: `@notrecode/threads` exposes no `threads.export` / `threads.import` operation,
 * and its schemas are stable contracts. A kernel/threads change that adds an adopt operation would replace this file;
 * see the README's "Kernel changes wanted". Nothing else in federation touches thread rows.
 */

const ParticipantJson = Schema.fromJsonString(ParticipantRef)
const PartsJson = Schema.fromJsonString(Schema.Array(MessagePart))
const ForkJson = Schema.fromJsonString(ThreadFork)
const ImportJson = Schema.fromJsonString(ThreadImport)

const ThreadRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.NullOr(Schema.String),
  created_by: ParticipantJson,
  created_at: Schema.Number,
  updated_at: Schema.Number,
  archived_at: Schema.NullOr(Schema.Number),
  forked_from: Schema.NullOr(ForkJson),
  imported_from: Schema.NullOr(ImportJson),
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

const threadColumns = 'id, title, project, created_by, created_at, updated_at, archived_at, forked_from, imported_from'
const messageColumns = 'id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at'

const toThread = (row: typeof ThreadRow.Type): Thread => ({
  id: row.id,
  title: row.title,
  project: row.project,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  archivedAt: row.archived_at,
  forkedFrom: row.forked_from,
  importedFrom: row.imported_from,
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

const encodeParticipant = Schema.encodeSync(ParticipantJson)
const encodeParts = Schema.encodeSync(PartsJson)
const encodeFork = Schema.encodeSync(ForkJson)
const encodeImport = Schema.encodeSync(ImportJson)

const run = <A>(effect: Effect.Effect<A, SqlError>): Effect.Effect<A, FederationStorageFailure> =>
  effect.pipe(
    Effect.mapError(
      cause =>
        new FederationStorageFailure({
          message: `reading thread rows for a move failed: ${cause.message}`,
          hint: 'check that the database file is writable and not held by another process, then retry',
        }),
    ),
  )

const decodeThreadRows = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))
const decodeThreads = (rows: ReadonlyArray<unknown>) => decodeThreadRows(rows).pipe(Effect.mapError(rowFailure))

const decodeMessageRows = Schema.decodeUnknownEffect(Schema.Array(MessageRow))
const decodeMessages = (rows: ReadonlyArray<unknown>) => decodeMessageRows(rows).pipe(Effect.mapError(rowFailure))

export class ThreadsMirror {
  static readonly readThread = (options: {
    readonly sql: SqlClient.SqlClient
    readonly thread: string
  }): Effect.Effect<Thread | undefined, FederationStorageFailure> =>
    Effect.gen(function* () {
      const rows = yield* run(options.sql`SELECT ${options.sql.literal(threadColumns)} FROM threads WHERE id = ${options.thread}`)
      const [thread] = (yield* decodeThreads(rows)).map(toThread)

      return thread
    })

  static readonly readMessages = (options: {
    readonly sql: SqlClient.SqlClient
    readonly thread: string
  }): Effect.Effect<ReadonlyArray<Message>, FederationStorageFailure> =>
    Effect.gen(function* () {
      const rows = yield* run(options.sql`SELECT ${options.sql.literal(messageColumns)} FROM messages WHERE thread_id = ${options.thread} ORDER BY seq ASC`)

      return (yield* decodeMessages(rows)).map(toMessage)
    })

  /** Adopts an owner-signed bundle: the thread row and every message, keeping ids and seq so the resource id stays valid. */
  static readonly importThread = (options: {
    readonly sql: SqlClient.SqlClient
    readonly thread: Thread
    readonly messages: ReadonlyArray<Message>
  }): Effect.Effect<void, FederationStorageFailure> =>
    options.sql
      .withTransaction(
        Effect.gen(function* () {
          yield* options.sql`INSERT INTO threads (id, title, project, created_by, created_at, updated_at, archived_at, forked_from, imported_from)
          VALUES (${options.thread.id}, ${options.thread.title}, ${options.thread.project}, ${encodeParticipant(options.thread.createdBy)}, ${options.thread.createdAt}, ${options.thread.updatedAt}, ${options.thread.archivedAt},
            ${options.thread.forkedFrom === null ? null : encodeFork(options.thread.forkedFrom)}, ${options.thread.importedFrom === null ? null : encodeImport(options.thread.importedFrom)})
          ON CONFLICT(id) DO UPDATE SET title = excluded.title, project = excluded.project, created_by = excluded.created_by,
            created_at = excluded.created_at, updated_at = excluded.updated_at, archived_at = excluded.archived_at,
            forked_from = excluded.forked_from, imported_from = excluded.imported_from`
          yield* options.sql`DELETE FROM messages WHERE thread_id = ${options.thread.id}`
          yield* Effect.forEach(
            options.messages,
            message =>
              options.sql`INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, correlation_id, at)
              VALUES (${message.id}, ${options.thread.id}, ${message.seq}, ${encodeParts(message.parts)}, ${encodeParticipant(message.author)},
                ${message.onBehalfOf === null ? null : encodeParticipant(message.onBehalfOf)}, ${message.correlationId}, ${message.at})`,
            { discard: true, concurrency: 1 },
          )
        }),
      )
      .pipe(Effect.mapError(storageFailure))
}
