import type { Migration } from '@maocode/storage-sqlite'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PrState, StewardAction, StewardConfig, StewardPhase, StewardStorageFailed } from './contracts.ts'

const statements = (...texts: ReadonlyArray<string>): Migration['run'] =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.forEach(texts, text => sql.unsafe(text), { discard: true }))

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-stewards',
    run: statements(
      `CREATE TABLE pr_stewards (
        id TEXT PRIMARY KEY,
        config TEXT NOT NULL,
        phase TEXT NOT NULL,
        seen TEXT,
        trigger_ids TEXT NOT NULL DEFAULT '[]',
        last_checked_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE pr_steward_actions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        steward_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT NOT NULL
      )`,
      `CREATE INDEX pr_steward_actions_steward ON pr_steward_actions (steward_id, seq)`,
    ),
  },
]

export const Seen = Schema.Struct({ pr: PrState, wokeForChecksAt: Schema.NullOr(Schema.String), updatedAt: Schema.NullOr(Schema.String) })

const StewardRow = Schema.Struct({
  id: Schema.String,
  config: Schema.fromJsonString(StewardConfig),
  phase: StewardPhase,
  seen: Schema.NullOr(Schema.fromJsonString(Seen)),
  trigger_ids: Schema.fromJsonString(Schema.Array(Schema.String)),
  last_checked_at: Schema.NullOr(Schema.Number),
  updated_at: Schema.Number,
})
export type StewardRow = typeof StewardRow.Type

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StewardRow))
const decodeActions = Schema.decodeUnknownEffect(Schema.Array(StewardAction))
const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(StewardConfig))
const encodeSeen = Schema.encodeEffect(Schema.fromJsonString(Seen))
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))

/** Stewards and their action log on the `SqlClient` in context. */
export const makeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const failed = (cause: unknown) => new StewardStorageFailed({ message: `pr-steward storage: ${String(cause)}` })
  const guard = <A, E>(effect: Effect.Effect<A, E>) => Effect.mapError(effect, failed)
  return {
    get: (id: string) =>
      guard(Effect.map(Effect.flatMap(sql`SELECT * FROM pr_stewards WHERE id = ${id}`, decodeRows), rows => Option.fromUndefinedOr(rows[0]))),
    list: guard(Effect.flatMap(sql`SELECT * FROM pr_stewards ORDER BY updated_at DESC, id LIMIT 500`, decodeRows)),
    /** Creates the steward, or replaces its config and puts it back to watching. */
    upsert: (input: { readonly id: string; readonly config: StewardConfig }) =>
      guard(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const config = yield* encodeConfig(input.config)
          yield* sql`INSERT INTO pr_stewards (id, config, phase, created_at, updated_at) VALUES (${input.id}, ${config}, 'watching', ${at}, ${at})
            ON CONFLICT (id) DO UPDATE SET config = excluded.config, phase = 'watching', updated_at = excluded.updated_at`
        }),
      ),
    setTriggers: (id: string, ids: ReadonlyArray<string>) =>
      guard(Effect.flatMap(encodeIds(ids), text => sql`UPDATE pr_stewards SET trigger_ids = ${text} WHERE id = ${id}`)),
    setPhase: (id: string, phase: typeof StewardPhase.Type) =>
      guard(Effect.flatMap(Clock.currentTimeMillis, at => sql`UPDATE pr_stewards SET phase = ${phase}, updated_at = ${at} WHERE id = ${id}`)),
    saveSeen: (id: string, seen: typeof Seen.Type) =>
      guard(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          const text = yield* encodeSeen(seen)
          yield* sql`UPDATE pr_stewards SET seen = ${text}, last_checked_at = ${at}, updated_at = ${at} WHERE id = ${id}`
        }),
      ),
    record: (id: string, kind: StewardAction['kind'], detail: string) =>
      guard(
        Effect.flatMap(
          Clock.currentTimeMillis,
          at => sql`INSERT INTO pr_steward_actions (steward_id, at, kind, detail) VALUES (${id}, ${at}, ${kind}, ${detail})`,
        ),
      ),
    actions: (id: string) =>
      guard(Effect.flatMap(sql`SELECT at, kind, detail FROM pr_steward_actions WHERE steward_id = ${id} ORDER BY seq DESC LIMIT 20`, decodeActions)),
  }
})

export type Store = Effect.Success<typeof makeStore>
