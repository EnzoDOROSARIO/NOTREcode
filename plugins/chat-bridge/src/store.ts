import { type Migration } from '@maocode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type ChatBinding, ChatBridgeStorageFailed, ChatEffort, type ChatPause, type ChatRoute } from './contracts.ts'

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
            Effect.andThen(
              sql`ALTER TABLE chat_bindings ADD COLUMN channel TEXT NOT NULL DEFAULT ''`,
              sql`ALTER TABLE chat_bindings ADD COLUMN guild TEXT NOT NULL DEFAULT ''`,
            ),
          ),
        ),
      ),
    ),
  },
  {
    /** Pauses of the bridge's answers: one row per thread, channel, or everything (`scope = 'all'`, empty target). */
    id: '003-chat-bridge-pauses',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      sql`CREATE TABLE chat_pauses (
        scope TEXT NOT NULL,
        target TEXT NOT NULL,
        paused_by TEXT NOT NULL,
        paused_at INTEGER NOT NULL,
        until INTEGER,
        PRIMARY KEY (scope, target)
      )`.pipe(Effect.asVoid),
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
  guild: Schema.String,
})
const decodeBindings = Schema.decodeUnknownEffect(Schema.Array(BindingRow))
const Claimed = Schema.Array(Schema.Struct({ key: Schema.String }))
const decodeClaimed = Schema.decodeUnknownEffect(Claimed)
const PauseRow = Schema.Struct({
  scope: Schema.Literals(['thread', 'channel', 'all']),
  target: Schema.String,
  paused_by: Schema.String,
  paused_at: Schema.Int,
  until: Schema.NullOr(Schema.Int),
})
const decodePauses = Schema.decodeUnknownEffect(Schema.Array(PauseRow))

const pauseOf = (row: typeof PauseRow.Type): ChatPause => ({
  scope: row.scope,
  target: row.scope === 'all' ? null : row.target,
  pausedBy: row.paused_by,
  pausedAt: row.paused_at,
  until: row.until,
})

const bindingOf = (row: typeof BindingRow.Type): ChatBinding => ({
  thread: row.thread,
  platform: row.platform,
  place: row.place,
  channel: row.channel,
  guild: row.guild,
  url: row.url,
  name: row.name,
  createdBy: row.created_by,
  createdAt: row.created_at,
  route: { model: row.route_model, effort: row.route_effort, agent: row.route_agent },
})

const failure = (what: string) => (cause: unknown) =>
  new ChatBridgeStorageFailed({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database with `mao doctor`, then retry.' })

/** The bridge's tables; no other plugin reads them. */
export const makeBridgeStore = (sql: SqlClient.SqlClient) => {
  const select = (where: 'thread' | 'place' | 'all', value = '') =>
    (where === 'thread'
      ? sql`SELECT * FROM chat_bindings WHERE thread = ${value}`
      : where === 'place'
        ? sql`SELECT * FROM chat_bindings WHERE place = ${value}`
        : sql`SELECT * FROM chat_bindings ORDER BY created_at, rowid`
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
      sql`INSERT INTO chat_bindings (thread, platform, place, channel, guild, url, name, created_by, created_at)
          VALUES (${binding.thread}, ${binding.platform}, ${binding.place}, ${binding.channel}, ${binding.guild}, ${binding.url}, ${binding.name}, ${binding.createdBy}, ${binding.createdAt})`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('record the chat binding')),
      ),
    setRoute: (thread: string, route: ChatRoute) =>
      sql`UPDATE chat_bindings SET route_model = ${route.model}, route_effort = ${route.effort}, route_agent = ${route.agent} WHERE thread = ${thread}`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('record the chat route')),
      ),
    /** Point a mirror at its new chat thread; the old one is no longer a place this bridge reads. */
    move: (input: { readonly thread: string; readonly place: string; readonly channel: string; readonly guild: string; readonly url: string }) =>
      sql`UPDATE chat_bindings SET place = ${input.place}, channel = ${input.channel}, guild = ${input.guild}, url = ${input.url} WHERE thread = ${input.thread}`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('move the chat binding')),
      ),
    remove: (thread: string) =>
      sql`DELETE FROM chat_bindings WHERE thread = ${thread}`.pipe(Effect.asVoid, Effect.mapError(failure('remove the chat binding'))),
    pauses: sql`SELECT * FROM chat_pauses ORDER BY paused_at, rowid`.pipe(
      Effect.flatMap(decodePauses),
      Effect.map(rows => rows.map(pauseOf)),
      Effect.mapError(failure('read the chat pauses')),
    ),
    /** Record a pause, replacing the one already on that scope and target (a new end time, a new author). */
    pause: (pause: ChatPause) =>
      sql`INSERT INTO chat_pauses (scope, target, paused_by, paused_at, until)
          VALUES (${pause.scope}, ${pause.target ?? ''}, ${pause.pausedBy}, ${pause.pausedAt}, ${pause.until})
          ON CONFLICT (scope, target) DO UPDATE SET paused_by = excluded.paused_by, paused_at = excluded.paused_at, until = excluded.until`.pipe(
        Effect.asVoid,
        Effect.mapError(failure('record the chat pause')),
      ),
    /** Drop one pause; the answer is whether it was there, so two processes ending it tell chat once. */
    resume: (scope: ChatPause['scope'], target: string | null) =>
      sql`DELETE FROM chat_pauses WHERE scope = ${scope} AND target = ${target ?? ''} RETURNING scope`.pipe(
        Effect.map(rows => rows.length > 0),
        Effect.mapError(failure('end the chat pause')),
      ),
    /** Claim one relay: false when this message was already relayed (a replay, a second observer). */
    claim: (key: string, at: number) =>
      sql`INSERT INTO chat_relays (key, claimed_at) VALUES (${key}, ${at}) ON CONFLICT (key) DO NOTHING RETURNING key`.pipe(
        Effect.flatMap(decodeClaimed),
        Effect.map(rows => rows.length > 0),
        Effect.mapError(failure('claim a chat relay')),
      ),
  }
}
