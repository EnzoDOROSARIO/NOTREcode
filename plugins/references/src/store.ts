import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { Reference, ReferencesStorageFailure } from './contracts.ts'

/**
 * The DSH plugin kept two per-record tables (`references`, `attachments`) in its `dshfiles_references` storage domain;
 * here they are this plugin's SQLite tables. Every read goes to the database, so a `mao references attach` in another
 * process is seen by the server's next prompt.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-references',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE references_saved (
            name TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            source TEXT NOT NULL,
            ref TEXT,
            path TEXT NOT NULL,
            description TEXT,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE references_attached (
            thread_id TEXT NOT NULL,
            name TEXT NOT NULL REFERENCES references_saved (name) ON DELETE CASCADE,
            position INTEGER NOT NULL,
            PRIMARY KEY (thread_id, name)
          )`,
        ]),
      ),
    ),
  },
]

const Row = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  source: Schema.String,
  ref: Schema.NullOr(Schema.String),
  path: Schema.String,
  description: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
})
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
/** Stored rows go through the contract, so a hand-edited row cannot enter the library. */
const decodeReferences = Schema.decodeUnknownEffect(Schema.Array(Reference))
const decodeNames = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ name: Schema.String })))

const storageFailure = (cause: { readonly message: string }) =>
  new ReferencesStorageFailure({
    message: `the saved references could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

const toReferences = (rows: ReadonlyArray<typeof Row.Type>) =>
  decodeReferences(
    rows.map(row => ({
      name: row.name,
      kind: row.kind,
      source: row.source,
      ref: row.ref,
      path: row.path,
      description: row.description,
      createdAt: row.created_at,
    })),
  )

export const makeReferenceStore = (sql: SqlClient.SqlClient) => {
  const all = sql`SELECT name, kind, source, ref, path, description, created_at FROM references_saved ORDER BY name`.pipe(
    Effect.flatMap(decodeRows),
    Effect.flatMap(toReferences),
    Effect.mapError(storageFailure),
  )
  const get = (name: string) =>
    sql`SELECT name, kind, source, ref, path, description, created_at FROM references_saved WHERE name = ${name}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(toReferences),
      Effect.map(references => references[0]),
      Effect.mapError(storageFailure),
    )
  const attachedNames = (threadId: string) =>
    sql`SELECT name FROM references_attached WHERE thread_id = ${threadId} ORDER BY position, name`.pipe(
      Effect.flatMap(decodeNames),
      Effect.map(rows => rows.map(row => row.name)),
      Effect.mapError(storageFailure),
    )
  const attached = (threadId: string) =>
    sql`SELECT s.name, s.kind, s.source, s.ref, s.path, s.description, s.created_at
        FROM references_attached a JOIN references_saved s ON s.name = a.name
        WHERE a.thread_id = ${threadId} ORDER BY a.position, a.name`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(toReferences),
      Effect.mapError(storageFailure),
    )
  const put = (reference: Reference) =>
    sql`INSERT INTO references_saved (name, kind, source, ref, path, description, created_at)
        VALUES (${reference.name}, ${reference.kind}, ${reference.source}, ${reference.ref}, ${reference.path}, ${reference.description}, ${reference.createdAt})
        ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, source = excluded.source, ref = excluded.ref, path = excluded.path,
          description = excluded.description, created_at = excluded.created_at`.pipe(Effect.asVoid, Effect.mapError(storageFailure))
  /** Detaches it everywhere in the same transaction (the cascade needs `foreign_keys`, so it is explicit). */
  const remove = (name: string) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM references_attached WHERE name = ${name}`
          const deleted = yield* sql`DELETE FROM references_saved WHERE name = ${name} RETURNING name`
          return deleted.length > 0
        }),
      )
      .pipe(Effect.mapError(storageFailure))
  const attach = (threadId: string, name: string) =>
    sql`INSERT INTO references_attached (thread_id, name, position)
        VALUES (${threadId}, ${name}, (SELECT COALESCE(MAX(position), -1) + 1 FROM references_attached WHERE thread_id = ${threadId}))
        ON CONFLICT (thread_id, name) DO NOTHING`.pipe(Effect.asVoid, Effect.mapError(storageFailure))
  const detach = (threadId: string, name: string) =>
    sql`DELETE FROM references_attached WHERE thread_id = ${threadId} AND name = ${name}`.pipe(Effect.asVoid, Effect.mapError(storageFailure))
  return { all, get, attached, attachedNames, put, remove, attach, detach }
}
