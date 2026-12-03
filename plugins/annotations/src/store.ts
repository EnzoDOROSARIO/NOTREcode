import type { Migration } from '@maocode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Annotation, AnnotationStorageFailure } from './contracts.ts'

/**
 * The drafts in this plugin's own SQLite table, so a reload, a second device of the same person or a server restart keeps
 * them until the message that carries them is sent. DSH kept them in the composer's client state, lost on reload.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-annotation-drafts',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE annotation_drafts (
            id TEXT PRIMARY KEY,
            thread TEXT NOT NULL,
            participant TEXT NOT NULL,
            text TEXT NOT NULL,
            comment TEXT NOT NULL,
            message_id TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX annotation_drafts_by_owner ON annotation_drafts (thread, participant, created_at)`,
        ]),
      ),
    ),
  },
]

const DraftRow = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  comment: Schema.String,
  message_id: Schema.String,
  created_at: Schema.Number,
})

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(DraftRow))

const storageFailure = (cause: { readonly message: string }) =>
  new AnnotationStorageFailure({
    message: `the draft annotations could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry; the drafts are unchanged.',
  })

/** Whose drafts: one person on one thread. */
export interface DraftOwner {
  readonly thread: string
  readonly participant: string
}

export interface NewDraft extends DraftOwner {
  readonly id: string
  readonly text: string
  readonly comment: string
  readonly messageId: string
  readonly createdAt: number
}

export const makeStore = (sql: SqlClient.SqlClient) => ({
  /** The owner's drafts, oldest first, numbered from 1. */
  list: (owner: DraftOwner): Effect.Effect<ReadonlyArray<Annotation>, AnnotationStorageFailure> =>
    sql`SELECT id, text, comment, message_id, created_at FROM annotation_drafts
        WHERE thread = ${owner.thread} AND participant = ${owner.participant}
        ORDER BY created_at ASC, id ASC`.pipe(
      Effect.flatMap(decodeRows),
      Effect.map(rows =>
        rows.map((row, position) => ({
          id: row.id,
          index: position + 1,
          text: row.text,
          comment: row.comment,
          messageId: row.message_id,
          createdAt: row.created_at,
        })),
      ),
      Effect.mapError(storageFailure),
    ),

  insert: (draft: NewDraft): Effect.Effect<void, AnnotationStorageFailure> =>
    sql`INSERT INTO annotation_drafts (id, thread, participant, text, comment, message_id, created_at)
        VALUES (${draft.id}, ${draft.thread}, ${draft.participant}, ${draft.text}, ${draft.comment}, ${draft.messageId}, ${draft.createdAt})`.pipe(
      Effect.asVoid,
      Effect.mapError(storageFailure),
    ),

  updateComment: (owner: DraftOwner, input: { readonly id: string; readonly comment: string }): Effect.Effect<void, AnnotationStorageFailure> =>
    sql`UPDATE annotation_drafts SET comment = ${input.comment}
        WHERE id = ${input.id} AND thread = ${owner.thread} AND participant = ${owner.participant}`.pipe(Effect.asVoid, Effect.mapError(storageFailure)),

  /** Deletes the named drafts of the owner; drafts another person or thread holds are never touched. */
  remove: (owner: DraftOwner, ids: ReadonlyArray<string>): Effect.Effect<void, AnnotationStorageFailure> =>
    ids.length === 0
      ? Effect.void
      : sql`DELETE FROM annotation_drafts
            WHERE thread = ${owner.thread} AND participant = ${owner.participant} AND ${sql.in('id', ids)}`.pipe(
          Effect.asVoid,
          Effect.mapError(storageFailure),
        ),
})

export type DraftStore = ReturnType<typeof makeStore>
