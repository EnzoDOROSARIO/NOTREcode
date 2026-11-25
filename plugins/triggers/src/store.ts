import { ParticipantSchema } from '@maocode/kernel'
import type { Migration } from '@maocode/storage-sqlite'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  Condition,
  type Fire,
  FireOutcome,
  RateLimit,
  SourceEvent,
  type Trigger,
  TriggerAction,
  TriggerOrigin,
  TriggersStorageFailure,
  TriggerSource,
} from './contracts.ts'
import type { Json } from './template.ts'

const statements = (...texts: ReadonlyArray<string>): Migration['run'] =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.forEach(texts, text => sql.unsafe(text), { discard: true }))

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-triggers',
    run: statements(
      `CREATE TABLE triggers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source TEXT NOT NULL,
        conditions TEXT NOT NULL,
        action TEXT NOT NULL,
        dedup_key TEXT,
        rate_limit TEXT NOT NULL,
        once INTEGER NOT NULL,
        enabled INTEGER NOT NULL,
        origin TEXT NOT NULL,
        file TEXT,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        summary TEXT NOT NULL,
        cursor TEXT,
        fires INTEGER NOT NULL DEFAULT 0,
        last_fired_at INTEGER,
        wake_thread TEXT
      )`,
      `CREATE INDEX triggers_enabled ON triggers (enabled, created_at)`,
      `CREATE INDEX triggers_wake_thread ON triggers (wake_thread)`,
      `CREATE TABLE trigger_fires (
        id TEXT PRIMARY KEY,
        trigger_id TEXT NOT NULL,
        trigger_name TEXT NOT NULL,
        at INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        reason TEXT NOT NULL,
        dedup_key TEXT,
        event TEXT NOT NULL,
        result TEXT,
        depth INTEGER NOT NULL
      )`,
      `CREATE INDEX trigger_fires_trigger ON trigger_fires (trigger_id, at)`,
      `CREATE INDEX trigger_fires_at ON trigger_fires (at)`,
      // At-least-once delivery collapses here: one live fire per (trigger, key); a failed fire frees the key for a retry.
      `CREATE UNIQUE INDEX trigger_fires_dedup ON trigger_fires (trigger_id, dedup_key) WHERE dedup_key IS NOT NULL AND outcome IN ('firing', 'fired')`,
      `CREATE TABLE trigger_produced (
        subject TEXT PRIMARY KEY,
        trigger_id TEXT NOT NULL,
        fire_id TEXT NOT NULL,
        depth INTEGER NOT NULL,
        at INTEGER NOT NULL
      ) WITHOUT ROWID`,
    ),
  },
  {
    id: '002-triggers-creator',
    run: statements(`ALTER TABLE triggers ADD COLUMN creator TEXT`),
  },
]

const json = <A, I>(schema: Schema.Codec<A, I>) => Schema.fromJsonString(Schema.toCodecJson(schema))

const TriggerRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: json(TriggerSource),
  conditions: json(Schema.Array(Condition)),
  action: json(TriggerAction),
  dedup_key: Schema.NullOr(Schema.String),
  rate_limit: json(RateLimit),
  once: Schema.Number,
  enabled: Schema.Number,
  origin: TriggerOrigin,
  file: Schema.NullOr(Schema.String),
  created_by: Schema.String,
  creator: Schema.NullOr(json(ParticipantSchema)),
  created_at: Schema.Number,
  updated_at: Schema.Number,
  summary: Schema.String,
  cursor: Schema.NullOr(Schema.fromJsonString(Schema.Json)),
  fires: Schema.Number,
  last_fired_at: Schema.NullOr(Schema.Number),
})
type TriggerRow = typeof TriggerRow.Type

const FireRow = Schema.Struct({
  id: Schema.String,
  trigger_id: Schema.String,
  trigger_name: Schema.String,
  at: Schema.Number,
  outcome: FireOutcome,
  reason: Schema.String,
  dedup_key: Schema.NullOr(Schema.String),
  event: json(SourceEvent),
  result: Schema.NullOr(Schema.fromJsonString(Schema.Json)),
  depth: Schema.Number,
})

const decodeTriggers = Schema.decodeUnknownEffect(Schema.Array(TriggerRow))
const decodeFires = Schema.decodeUnknownEffect(Schema.Array(FireRow))
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ count: Schema.Number })))
const decodeProduced = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ trigger_id: Schema.String, depth: Schema.Number })))
const encodeSource = Schema.encodeEffect(json(TriggerSource))
const encodeConditions = Schema.encodeEffect(json(Schema.Array(Condition)))
const encodeAction = Schema.encodeEffect(json(TriggerAction))
const encodeRate = Schema.encodeEffect(json(RateLimit))
const encodeEvent = Schema.encodeEffect(json(SourceEvent))
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))
const encodeParticipant = Schema.encodeEffect(json(ParticipantSchema))

const toTrigger = (row: TriggerRow): Trigger => {
  const trigger: Trigger = {
    id: row.id,
    name: row.name,
    source: row.source,
    where: row.conditions,
    action: row.action,
    dedupKey: row.dedup_key,
    rateLimit: row.rate_limit,
    once: row.once === 1,
    enabled: row.enabled === 1,
    origin: row.origin,
    file: row.file,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    summary: row.summary,
    fires: row.fires,
    lastFiredAt: row.last_fired_at,
  }
  return row.creator === null ? trigger : { ...trigger, creator: row.creator }
}

const toFire = (row: typeof FireRow.Type): Fire => ({
  id: row.id,
  triggerId: row.trigger_id,
  triggerName: row.trigger_name,
  at: row.at,
  outcome: row.outcome,
  reason: row.reason,
  dedupKey: row.dedup_key,
  event: row.event,
  result: row.result,
  depth: row.depth,
})

export interface StoredTrigger {
  readonly trigger: Trigger
  readonly cursor: Json | null
}

const wakeThreadOf = (action: TriggerAction) => (action._tag === 'Wake' ? action.threadId : null)

/** Trigger definitions, their source cursors, the fire history and the subjects fires produced (loop protection). */
export const makeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const now = Clock.currentTimeMillis
  const failure = (operation: string) => (cause: unknown) =>
    new TriggersStorageFailure({
      message: `triggers ${operation} failed: ${String(cause)}`,
      hint: 'Check the installation database (mao status) and retry; the trigger tables are migrated at startup.',
    })
  const query =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, TriggersStorageFailure, R> =>
      Effect.mapError(effect, failure(operation))

  const getRow = (id: string) =>
    query('get')(Effect.map(Effect.flatMap(sql`SELECT * FROM triggers WHERE id = ${id}`, decodeTriggers), rows => Option.fromUndefinedOr(rows[0])))

  return {
    get: (id: string) =>
      Effect.map(
        getRow(id),
        Option.map(row => ({ trigger: toTrigger(row), cursor: row.cursor }) satisfies StoredTrigger),
      ),

    list: (filter: { readonly enabled?: boolean | undefined; readonly threadId?: string | undefined; readonly origin?: 'api' | 'file' | undefined }) =>
      query('list')(
        Effect.map(
          Effect.flatMap(
            sql`SELECT * FROM triggers WHERE ${sql.and([
              ...(filter.enabled === undefined ? [] : [sql`enabled = ${filter.enabled ? 1 : 0}`]),
              ...(filter.threadId === undefined ? [] : [sql`wake_thread = ${filter.threadId}`]),
              ...(filter.origin === undefined ? [] : [sql`origin = ${filter.origin}`]),
            ])} ORDER BY created_at DESC, id DESC LIMIT 1000`,
            decodeTriggers,
          ),
          rows => rows.map(row => ({ trigger: toTrigger(row), cursor: row.cursor }) satisfies StoredTrigger),
        ),
      ),

    /** Inserts or replaces the definition; replacing keeps the counters and resets the cursor only when the source changed. */
    put: (trigger: Trigger) =>
      query('put')(
        Effect.gen(function* () {
          const source = yield* encodeSource(trigger.source)
          const conditions = yield* encodeConditions(trigger.where)
          const action = yield* encodeAction(trigger.action)
          const rate = yield* encodeRate(trigger.rateLimit)
          const creator = trigger.creator === undefined ? null : yield* encodeParticipant(trigger.creator)
          yield* sql`INSERT INTO triggers (id, name, source, conditions, action, dedup_key, rate_limit, once, enabled, origin, file, created_by, creator, created_at, updated_at, summary, wake_thread)
            VALUES (${trigger.id}, ${trigger.name}, ${source}, ${conditions}, ${action}, ${trigger.dedupKey}, ${rate}, ${trigger.once ? 1 : 0}, ${trigger.enabled ? 1 : 0},
              ${trigger.origin}, ${trigger.file}, ${trigger.createdBy}, ${creator}, ${trigger.createdAt}, ${trigger.updatedAt}, ${trigger.summary}, ${wakeThreadOf(trigger.action)})
            ON CONFLICT (id) DO UPDATE SET name = excluded.name,
              cursor = CASE WHEN triggers.source = excluded.source THEN triggers.cursor ELSE NULL END,
              source = excluded.source, conditions = excluded.conditions, action = excluded.action, dedup_key = excluded.dedup_key,
              rate_limit = excluded.rate_limit, once = excluded.once, enabled = excluded.enabled, origin = excluded.origin, file = excluded.file, creator = excluded.creator,
              updated_at = excluded.updated_at, summary = excluded.summary, wake_thread = excluded.wake_thread`
        }),
      ),

    setEnabled: (id: string, enabled: boolean) =>
      query('setEnabled')(Effect.flatMap(now, at => sql`UPDATE triggers SET enabled = ${enabled ? 1 : 0}, updated_at = ${at} WHERE id = ${id}`)),

    remove: (id: string) => query('remove')(sql`DELETE FROM triggers WHERE id = ${id}`),

    saveCursor: (id: string, cursor: Json) =>
      query('saveCursor')(Effect.flatMap(encodeJson(cursor), text => sql`UPDATE triggers SET cursor = ${text} WHERE id = ${id}`)),

    /** Claims the dedup key by inserting the fire as `firing`; false when a live fire already holds the key. */
    begin: (fire: Fire) =>
      query('begin')(
        Effect.gen(function* () {
          const event = yield* encodeEvent(fire.event)
          const rows = yield* sql`INSERT OR IGNORE INTO trigger_fires (id, trigger_id, trigger_name, at, outcome, reason, dedup_key, event, result, depth)
            VALUES (${fire.id}, ${fire.triggerId}, ${fire.triggerName}, ${fire.at}, ${fire.outcome}, ${fire.reason}, ${fire.dedupKey}, ${event}, NULL, ${fire.depth})
            RETURNING id`
          return rows.length > 0
        }),
      ),

    /** Records a finished fire; a `fired` one bumps the trigger's counters in the same transaction. */
    settle: (fire: Fire) =>
      query('settle')(
        sql.withTransaction(
          Effect.gen(function* () {
            const event = yield* encodeEvent(fire.event)
            const result = fire.result === null ? null : yield* encodeJson(fire.result)
            yield* sql`INSERT INTO trigger_fires (id, trigger_id, trigger_name, at, outcome, reason, dedup_key, event, result, depth)
              VALUES (${fire.id}, ${fire.triggerId}, ${fire.triggerName}, ${fire.at}, ${fire.outcome}, ${fire.reason}, ${fire.dedupKey}, ${event}, ${result}, ${fire.depth})
              ON CONFLICT (id) DO UPDATE SET outcome = excluded.outcome, reason = excluded.reason, result = excluded.result`
            if (fire.outcome === 'fired') yield* sql`UPDATE triggers SET fires = fires + 1, last_fired_at = ${fire.at} WHERE id = ${fire.triggerId}`
          }),
        ),
      ),

    /** Fires left `firing` by a crash free their dedup key, so the event can fire again. */
    abandonFiring: query('abandonFiring')(
      sql`UPDATE trigger_fires SET outcome = 'failed', reason = 'interrupted: the process stopped while the action ran' WHERE outcome = 'firing'`,
    ),

    firedSince: (id: string, since: number) =>
      query('firedSince')(
        Effect.map(
          Effect.flatMap(
            sql`SELECT COUNT(*) AS count FROM trigger_fires WHERE trigger_id = ${id} AND outcome IN ('firing', 'fired') AND at > ${since}`,
            decodeCounts,
          ),
          rows => rows[0]?.count ?? 0,
        ),
      ),

    history: (filter: { readonly id?: string | undefined; readonly outcomes?: ReadonlyArray<string> | undefined; readonly limit: number }) =>
      query('history')(
        Effect.map(
          Effect.flatMap(
            sql`SELECT * FROM trigger_fires WHERE ${sql.and([
              ...(filter.id === undefined ? [] : [sql`trigger_id = ${filter.id}`]),
              ...(filter.outcomes === undefined ? [] : [sql.in('outcome', filter.outcomes)]),
            ])} ORDER BY at DESC, id DESC LIMIT ${filter.limit}`,
            decodeFires,
          ),
          rows => rows.map(toFire),
        ),
      ),

    produced: (subject: string) =>
      query('produced')(
        Effect.map(Effect.flatMap(sql`SELECT trigger_id, depth FROM trigger_produced WHERE subject = ${subject}`, decodeProduced), rows =>
          Option.fromUndefinedOr(rows[0]),
        ),
      ),

    recordProduced: (entry: { readonly subject: string; readonly triggerId: string; readonly fireId: string; readonly depth: number }) =>
      query('recordProduced')(
        Effect.flatMap(
          now,
          at =>
            sql`INSERT OR REPLACE INTO trigger_produced (subject, trigger_id, fire_id, depth, at) VALUES (${entry.subject}, ${entry.triggerId}, ${entry.fireId}, ${entry.depth}, ${at})`,
        ),
      ),
  }
})

export type Store = Effect.Success<typeof makeStore>
