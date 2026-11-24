import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PromptStorageFailure, SavedPrompt } from './contracts.ts'

/**
 * Migrated from `@dshfiles/prompt-stash` `src/store.ts` (MIT). The DSH plugin stored one JSON-domain table through
 * `@deepseek-ai/dsh-storage-domain`; here the same rows live in this plugin's own SQLite table, migrated and recorded
 * by `@maocode/storage-sqlite`, so any entry point that provides a `SqlClient` can load it.
 *
 * Delta from upstream: the library revision is persisted next to the prompts (upstream derived it from the stored
 * edits and the process start time, so it could serve a revision below one a reader already saw after a restart).
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-prompt-stash-library',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE prompt_stash_prompts (
            id TEXT PRIMARY KEY,
            revision TEXT NOT NULL,
            title TEXT NOT NULL,
            text TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX prompt_stash_prompts_by_updated ON prompt_stash_prompts (updated_at DESC)`,
          sql`CREATE TABLE prompt_stash_library (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            revision INTEGER NOT NULL
          )`,
        ]),
      ),
    ),
  },
]

const PromptRow = Schema.Struct({
  id: Schema.String,
  revision: Schema.String,
  title: Schema.String,
  text: Schema.String,
  updated_at: Schema.Number,
})
type PromptRow = typeof PromptRow.Type

const RevisionRow = Schema.Struct({ revision: Schema.Number })

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(PromptRow))
const decodeRevision = Schema.decodeUnknownEffect(Schema.Array(RevisionRow))
/** Stored rows go through the contract, so a hand-edited or half-written row cannot enter the library. */
const decodePrompts = Schema.decodeUnknownEffect(Schema.Array(SavedPrompt))

const storageFailure = (cause: { readonly message: string }) =>
  new PromptStorageFailure({
    message: `the prompt library could not be read or written: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry; the stored prompts are unchanged',
  })

const toSavedPrompt = (row: PromptRow): SavedPrompt => ({
  id: row.id,
  revision: row.revision,
  title: row.title,
  text: row.text,
  updatedAt: row.updated_at,
})

const writeRevision = (sql: SqlClient.SqlClient, revision: number) =>
  sql`INSERT INTO prompt_stash_library (id, revision) VALUES (1, ${revision})
      ON CONFLICT (id) DO UPDATE SET revision = excluded.revision`

export const makeStore = (sql: SqlClient.SqlClient) => ({
  /** Every stored prompt, newest edit first, exactly as `prompts.list` orders them. */
  load: () =>
    sql`SELECT id, revision, title, text, updated_at FROM prompt_stash_prompts ORDER BY updated_at DESC, id ASC`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(rows => decodePrompts(rows.map(toSavedPrompt))),
      Effect.mapError(storageFailure),
    ),

  /** The library revision of the last applied write, or `undefined` for a library nothing has written yet. */
  revision: () =>
    sql`SELECT revision FROM prompt_stash_library WHERE id = 1`.pipe(
      Effect.flatMap(decodeRevision),
      Effect.map(rows => rows[0]?.revision),
      Effect.mapError(storageFailure),
    ),

  save: (prompt: SavedPrompt, libraryRevision: number) =>
    Effect.gen(function* () {
      yield* sql`INSERT INTO prompt_stash_prompts (id, revision, title, text, updated_at)
        VALUES (${prompt.id}, ${prompt.revision}, ${prompt.title}, ${prompt.text}, ${prompt.updatedAt})
        ON CONFLICT (id) DO UPDATE SET
          revision = excluded.revision,
          title = excluded.title,
          text = excluded.text,
          updated_at = excluded.updated_at`
      yield* writeRevision(sql, libraryRevision)
    }).pipe(sql.withTransaction, Effect.asVoid, Effect.mapError(storageFailure)),

  remove: (id: string, libraryRevision: number) =>
    Effect.gen(function* () {
      yield* sql`DELETE FROM prompt_stash_prompts WHERE id = ${id}`
      yield* writeRevision(sql, libraryRevision)
    }).pipe(sql.withTransaction, Effect.asVoid, Effect.mapError(storageFailure)),
})
