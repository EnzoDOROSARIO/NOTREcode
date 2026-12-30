import type { Migration } from '@notrecode/storage'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Clock, Effect, Record, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { SqlError } from 'effect/sql/SqlError'
import { ProgramCheck } from './check.ts'
import { NotreUiNotFound, NotreUiStorageFailure, SavedCard, ScopeState } from './contracts.ts'

/**
 * NOTREui's own SQLite tables, following `plugins/prompt-stash`.
 *
 * - **Saved**, the pinned and imported programs across threads, newest first, at most `maxSaved`. Secret variables (a
 *   `type: "password"` field's binding) are dropped before a pin is written.
 * - **Cards** and **Shared** are only read now: a card's values and its thread's `@` values live in shared panels
 *   (`card-panel.ts`), and these rows are what a card opened for the first time copies there. They go once every card
 *   was copied or is old enough.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-notreui-state',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE notreui_cards (
            thread_id TEXT NOT NULL,
            card_key TEXT NOT NULL,
            card TEXT NOT NULL,
            locked INTEGER NOT NULL,
            answered TEXT NOT NULL,
            revision INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (thread_id, card_key)
          )`,
          sql`CREATE TABLE notreui_shared (
            thread_id TEXT PRIMARY KEY,
            shared TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE notreui_saved (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            source TEXT NOT NULL,
            vars TEXT NOT NULL,
            thread_id TEXT,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX notreui_saved_by_created ON notreui_saved (created_at DESC)`,
        ]),
      ),
    ),
  },
]

const defaultMaxSaved = 500

const ScopeJson = Schema.fromJsonString(ScopeState)
const VarsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
const AnsweredJson = Schema.fromJsonString(Schema.Array(Schema.String))

const CardRow = Schema.Struct({ card: ScopeJson, locked: Schema.Number, answered: AnsweredJson })
const SharedRow = Schema.Struct({ shared: ScopeJson })
const SavedRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  source: Schema.String,
  vars: VarsJson,
  thread_id: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
})
type SavedRow = typeof SavedRow.Type

const decodeCards = Schema.decodeUnknownEffect(Schema.Array(CardRow))
const decodeShared = Schema.decodeUnknownEffect(Schema.Array(SharedRow))
const decodeSaved = Schema.decodeUnknownEffect(Schema.Array(SavedRow))
const encodeVars = Schema.encodeSync(VarsJson)

const storageFailure = (cause: { readonly message: string }) =>
  new NotreUiStorageFailure({
    message: `the NOTREui state could not be read or written: ${cause.message}`,
    hint: 'check that the SQLite database file is writable and not locked by another process, then retry; the stored cards are unchanged',
  })

/** `scope` without the variables named in `secrets` (a sigil in the name is ignored: `$pin` and `pin` are one variable). */
const withoutSecrets = (scope: ScopeState, secrets: ReadonlyArray<string>): ScopeState => {
  if (secrets.length === 0) return scope
  const names = new Set(secrets.map(name => name.replace(/^[$@]/u, '')))
  const keep = (vars: ScopeState['vars']) => Record.filter(vars, (_, name) => !names.has(name))
  return { vars: keep(scope.vars), initials: keep(scope.initials) }
}

const toSaved = (row: SavedRow): SavedCard => ({
  id: row.id,
  title: row.title,
  source: row.source,
  vars: row.vars,
  threadId: row.thread_id,
  createdAt: row.created_at,
})

export interface SaveCard {
  readonly title?: string | undefined
  readonly source: string
  readonly vars?: { readonly [name: string]: Schema.Json } | undefined
  readonly threadId?: string | undefined
  readonly secrets?: ReadonlyArray<string> | undefined
}

export const makeStore = (sql: SqlClient.SqlClient, options: { readonly maxSaved?: number | undefined } = {}) => {
  const maxSaved = options.maxSaved ?? defaultMaxSaved

  /** What the old table kept of one card, without its secrets: its `$` values, its lock and its answers. */
  const keptCard = (threadId: string, cardKey: string) =>
    sql`SELECT card, locked, answered FROM notreui_cards WHERE thread_id = ${threadId} AND card_key = ${cardKey}`.pipe(
      Effect.flatMap(decodeCards),
      Effect.map(rows => {
        const row = rows[0]
        return row === undefined ? undefined : { vars: row.card.vars, locked: row.locked !== 0, answered: row.answered }
      }),
      Effect.mapError(storageFailure),
    )

  /** What the old table kept of a thread's `@` values. */
  const keptShared = (threadId: string) =>
    sql`SELECT shared FROM notreui_shared WHERE thread_id = ${threadId}`.pipe(
      Effect.flatMap(decodeShared),
      Effect.map(rows => rows[0]?.shared.vars),
      Effect.mapError(storageFailure),
    )

  const readSaved = () =>
    sql`SELECT id, title, source, vars, thread_id, created_at FROM notreui_saved ORDER BY created_at DESC, rowid DESC`.pipe(
      Effect.flatMap(decodeSaved),
      Effect.map(rows => rows.map(toSaved)),
    )

  /** Runs `body` in one write transaction; SQL and decoding failures become one storage failure, decisions pass through. */
  const inTransaction = <A, E>(body: Effect.Effect<A, E>): Effect.Effect<A, Exclude<E, SqlError | Schema.SchemaError> | NotreUiStorageFailure> =>
    // SAFETY: the mapError turns every SqlError and SchemaError into a storage failure, so neither stays in the error
    // channel; TypeScript cannot narrow the generic `E` through the `instanceof` and `isSchemaError` checks.
    body.pipe(
      sql.withTransaction,
      Effect.mapError(error => (error instanceof SqlError || Schema.isSchemaError(error) ? storageFailure(error) : error)),
    ) as Effect.Effect<A, Exclude<E, SqlError | Schema.SchemaError> | NotreUiStorageFailure>

  const listSaved = (input: {
    readonly search?: string | undefined
    readonly limit?: number | undefined
  }): Effect.Effect<{ readonly cards: ReadonlyArray<SavedCard> }, NotreUiStorageFailure> =>
    inTransaction(
      Effect.map(readSaved(), cards => {
        const search = input.search?.trim().toLowerCase() ?? ''
        const found = search === '' ? cards : cards.filter(card => card.title.toLowerCase().includes(search) || card.source.toLowerCase().includes(search))
        return { cards: input.limit === undefined ? found : found.slice(0, input.limit) }
      }),
    )

  const save = (input: SaveCard): Effect.Effect<SavedCard, NotreUiStorageFailure | NotreUiNotFound> =>
    inTransaction(
      Effect.gen(function* () {
        const summary = ProgramCheck.summary(input.source)
        if (!summary.draws)
          return yield* new NotreUiNotFound({
            message: 'the program draws no catalog component, so there is no card to save',
            hint: 'check it with notreui.check: it needs a `root = Card(…)` (or another catalog component) that evaluates',
          })
        const threadId = input.threadId ?? null
        const vars = withoutSecrets({ vars: input.vars ?? {}, initials: {} }, input.secrets ?? []).vars
        const title = input.title?.trim() === undefined || input.title.trim() === '' ? summary.title : input.title.trim()
        const cards = yield* readSaved()
        const existing = cards.find(card => card.source === input.source && card.threadId === threadId)
        if (existing !== undefined) {
          // Pinning the same program from the same thread again refreshes its snapshot and keeps its place and id.
          yield* sql`UPDATE notreui_saved SET title = ${title}, vars = ${encodeVars(vars)} WHERE id = ${existing.id}`
          return { ...existing, title, vars }
        }
        if (cards.length >= maxSaved)
          return yield* new NotreUiStorageFailure({
            message: `${String(cards.length)} saved cards are kept already, the most this installation keeps`,
            hint: 'delete saved cards you no longer need from the Saved cards panel, or raise `notreui.maxSaved` in Settings › Plugins, then pin again',
          })
        const card: SavedCard = { id: `sv-${WallClock.randomId()}`, title, source: input.source, vars, threadId, createdAt: yield* Clock.currentTimeMillis }
        yield* sql`INSERT INTO notreui_saved (id, title, source, vars, thread_id, created_at)
          VALUES (${card.id}, ${card.title}, ${card.source}, ${encodeVars(card.vars)}, ${card.threadId}, ${card.createdAt})`

        return card
      }),
    )

  const remove = (input: { readonly id: string }): Effect.Effect<{ readonly removed: string }, NotreUiStorageFailure | NotreUiNotFound> =>
    inTransaction(
      Effect.gen(function* () {
        const rows = yield* sql<{ readonly id: string }>`SELECT id FROM notreui_saved WHERE id = ${input.id}`
        if (rows.length === 0)
          return yield* new NotreUiNotFound({
            message: `no saved card has the id ${input.id}`,
            hint: 'list the saved cards with notreui.saved.list and use one of their ids; it may have been deleted already',
          })
        yield* sql`DELETE FROM notreui_saved WHERE id = ${input.id}`

        return { removed: input.id }
      }),
    )

  return { keptCard, keptShared, listSaved, save, remove }
}
