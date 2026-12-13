import type { Migration } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlError } from 'effect/sql/SqlError'
import { PromptStorageFailure, SavedPrompt } from './contracts.ts'

/**
 * Migrated from `@dshfiles/prompt-stash` `src/store.ts` (MIT). The DSH plugin stored one JSON-domain table through
 * `@deepseek-ai/dsh-storage-domain`; here the same rows live in this plugin's own SQLite table, migrated and recorded
 * by `@notrecode/storage-sqlite`, so any entry point that provides a `SqlClient` can load it.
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

/** A transaction's own SQL failure becomes a storage failure; a decision's error passes through untouched. */
const asStorageFailure = <E>(error: E | SqlError): E | PromptStorageFailure => (error instanceof SqlError ? storageFailure(error) : error)

/** The stored library at one instant: the revision of the last applied write and the rows it applies to. */
export interface PromptSnapshot {
  /** `undefined` for a library nothing has written yet. */
  readonly revision: number | undefined
  /** Every stored prompt, newest edit first, exactly as `prompts.list` orders them. */
  readonly prompts: ReadonlyArray<SavedPrompt>
}

export const makeStore = (sql: SqlClient.SqlClient) => {
  const readSnapshot = (): Effect.Effect<PromptSnapshot, PromptStorageFailure> =>
    Effect.gen(function* () {
      const rows = yield* sql`SELECT id, revision, title, text, updated_at FROM prompt_stash_prompts ORDER BY updated_at DESC, id ASC`.pipe(
        Effect.flatMap(decodeRows),
        Effect.mapError(storageFailure),
      )
      const revisions = yield* sql`SELECT revision FROM prompt_stash_library WHERE id = 1`.pipe(Effect.flatMap(decodeRevision), Effect.mapError(storageFailure))
      const prompts = yield* decodePrompts(rows.map(toSavedPrompt)).pipe(Effect.mapError(storageFailure))

      return { revision: revisions[0]?.revision, prompts }
    })

  return {
    /**
     * The stored revision and rows read inside one transaction, so a reader never pairs a revision with rows written
     * after it. Writable connections take the write lock with `BEGIN IMMEDIATE`, so this also waits out a writer in
     * another process instead of reading a half-applied library.
     */
    snapshot: (): Effect.Effect<PromptSnapshot, PromptStorageFailure> => readSnapshot().pipe(sql.withTransaction, Effect.catchTag('SqlError', storageFailure)),

    /**
     * Runs `decide` against a snapshot read inside one write transaction, and commits the `save` or `remove` call it
     * makes with it. This is what makes the transaction the authority: a second process on the same file either runs
     * entirely before this one or waits for it and then decides against the rows it committed, so it can refuse a stale
     * write but never overwrite one.
     */
    compareAndWrite: <A, E>(decide: (snapshot: PromptSnapshot) => Effect.Effect<A, E>): Effect.Effect<A, E | PromptStorageFailure> =>
      readSnapshot().pipe(
        Effect.flatMap(decide),
        sql.withTransaction,
        Effect.catch(error => Effect.fail(asStorageFailure(error))),
      ),

    /** Writes one prompt and the library revision; call it from inside `compareAndWrite` so both commit together. */
    save: (prompt: SavedPrompt, libraryRevision: number) =>
      Effect.andThen(
        sql`INSERT INTO prompt_stash_prompts (id, revision, title, text, updated_at)
          VALUES (${prompt.id}, ${prompt.revision}, ${prompt.title}, ${prompt.text}, ${prompt.updatedAt})
          ON CONFLICT (id) DO UPDATE SET
            revision = excluded.revision,
            title = excluded.title,
            text = excluded.text,
            updated_at = excluded.updated_at`,
        writeRevision(sql, libraryRevision),
      ).pipe(Effect.asVoid, Effect.catchTag('SqlError', storageFailure)),

    /** Deletes one prompt and writes the library revision; call it from inside `compareAndWrite`. */
    remove: (id: string, libraryRevision: number) =>
      Effect.andThen(sql`DELETE FROM prompt_stash_prompts WHERE id = ${id}`, writeRevision(sql, libraryRevision)).pipe(
        Effect.asVoid,
        Effect.catchTag('SqlError', storageFailure),
      ),
  }
}
