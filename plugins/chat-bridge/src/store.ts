import { type Migration } from '@maocode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type ChatBinding, ChatBridgeStorageFailed, ChatEffort, type ChatRoute } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-chat-bridge',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE chat_bindings (
          thread TEXT PRIMARY KEY,
          platform TEXT NOT NULL,
          place TEXT NOT NULL,
          url TEXT NOT NULL,
          name TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (platform, place)
        )`,
        // One row per relayed message, either way: a Gateway replay or a second observer posts it once.
        sql`CREATE TABLE chat_relays (key TEXT PRIMARY KEY, claimed_at INTEGER NOT NULL)`,
      ),
    ),
  },
  {
    /** What the owner's turns from chat run on (one nullable column each, the thread default when null), and the channel. */
    id: '002-chat-bridge-route',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`ALTER TABLE chat_bindings ADD COLUMN route_model TEXT`,
        Effect.andThen(
          sql`ALTER TABLE chat_bindings ADD COLUMN route_effort TEXT`,
          Effect.andThen(
            sql`ALTER TABLE chat_bindings ADD COLUMN route_agent TEXT`,
            sql`ALTER TABLE chat_bindings ADD COLUMN channel TEXT NOT NULL DEFAULT ''`,
          ),
        ),
      ),
    ),
  },
]

const BindingRow = Schema.Struct({
  thread: Schema.String,
  platform: Schema.String,
  place: Schema.String,
  url: Schema.String,
  name: Schema.String,
  created_by: Schema.String,
  created_at: Schema.Int,
  route_model: Schema.NullOr(Schema.String),
  route_effort: Schema.NullOr(ChatEffort),
  route_agent: Schema.NullOr(Schema.String),
  channel: Schema.String,
})
const decodeBindings = Schema.decodeUnknownEffect(Schema.Array(BindingRow))
const Claimed = Schema.Array(Schema.Struct({ key: Schema.String }))
const decodeClaimed = Schema.decodeUnknownEffect(Claimed)

const bindingOf = (row: typeof BindingRow.Type): ChatBinding => ({
  thread: row.thread,
  platform: row.platform,
  place: row.place,
  channel: row.channel,
  url: row.url,
  name: row.name,
  createdBy: row.created_by,
  createdAt: row.created_at,
  route: { model: row.route_model, effort: row.route_effort, agent: row.route_agent },
})

const failure = (what: string) => (cause: unknown) =>
  new ChatBridgeStorageFailed({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database with `mao doctor`, then retry.' })

/** The bridge's two tables; no other plugin reads them. */
export const makeBridgeStore = (sql: SqlClient.SqlClient) => {
  const select = (where: 'thread' | 'place' | 'all', value = '') =>
    (where === 'thread'
      ? sql`SELECT * FROM chat_bindings WHERE thread = ${value}`
      : where === 'place'
        ? sql`SELECT * FROM chat_bindings WHERE place = ${value}`
        : sql`SELECT * FROM chat_bindings ORDER BY created_at, thread`
    ).pipe(
      Effect.flatMap(decodeBindings),
      Effect.map(rows => rows.map(bindingOf)),
      Effect.mapError(failure('read the chat bindings')),
    )
  return {
    all: select('all'),
    byThread: (thread: string) => Effect.map(select('thread', thread), rows => rows[0]),
    byPlace: (place: string) => Effect.map(select('place', place), rows => rows[0]),
    insert: (binding: ChatBinding) =>
      sql`INSERT INTO chat_bindings (thread, platform, place, channel, url, name, created_by, created_at)
          VALUES (${binding.thread}, ${binding.platform}, ${binding.place}, ${binding.channel}, ${binding.url}, ${binding.name}, ${binding.createdBy}, ${binding.createdAt})`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('record the chat binding')),
      ),
    setRoute: (thread: string, route: ChatRoute) =>
      sql`UPDATE chat_bindings SET route_model = ${route.model}, route_effort = ${route.effort}, route_agent = ${route.agent} WHERE thread = ${thread}`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('record the chat route')),
      ),
    remove: (thread: string) =>
      sql`DELETE FROM chat_bindings WHERE thread = ${thread}`.pipe(Effect.asVoid, Effect.mapError(failure('remove the chat binding'))),
    /** Claim one relay: false when this message was already relayed (a replay, a second observer). */
    claim: (key: string, at: number) =>
      sql`INSERT INTO chat_relays (key, claimed_at) VALUES (${key}, ${at}) ON CONFLICT (key) DO NOTHING RETURNING key`.pipe(
        Effect.flatMap(decodeClaimed),
        Effect.map(rows => rows.length > 0),
        Effect.mapError(failure('claim a chat relay')),
      ),
  }
}
