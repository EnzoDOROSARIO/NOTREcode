import type { Migration } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { AgentDirectoryFailure, AgentEvent, type AgentEventKind, agentLimits, AgentThread } from './contracts.ts'

/**
 * The directory's own record, after `@dshfiles/agents` `src/store.ts` (MIT): the threads each agent ran in and its
 * history. The agents themselves are configuration (`agent-loop.agents`); only what a configuration file cannot hold
 * (what happened, and when) lives here, bounded per agent.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-agents-directory',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE agents_threads (
            handle TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            title TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            last_run_at INTEGER NOT NULL,
            PRIMARY KEY (handle, thread_id)
          )`,
          sql`CREATE INDEX agents_threads_by_handle ON agents_threads (handle, last_run_at DESC)`,
          sql`CREATE TABLE agents_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            handle TEXT NOT NULL,
            at INTEGER NOT NULL,
            kind TEXT NOT NULL,
            detail TEXT NOT NULL,
            thread_id TEXT
          )`,
          sql`CREATE INDEX agents_events_by_handle ON agents_events (handle, id DESC)`,
        ]),
      ),
    ),
  },
]

const ThreadRow = Schema.Struct({ thread_id: Schema.String, title: Schema.String, started_at: Schema.Number, last_run_at: Schema.Number })
const EventRow = Schema.Struct({ id: Schema.Number, at: Schema.Number, kind: Schema.String, detail: Schema.String, thread_id: Schema.NullOr(Schema.String) })
const CountRow = Schema.Struct({ total: Schema.Number, last: Schema.NullOr(Schema.Number) })

const storageFailure = (cause: { readonly message: string }) =>
  new AgentDirectoryFailure({
    message: `the agent history could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database is writable and not locked by another process, then retry; the agents themselves are unchanged.',
  })

const decodeThreads = Schema.decodeUnknownEffect(Schema.Array(ThreadRow))
const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(EventRow))
const decodeCount = Schema.decodeUnknownEffect(Schema.Array(CountRow))
/** Stored rows go through the contract, so a hand-edited row cannot reach a reader. */
const asThreads = Schema.decodeUnknownEffect(Schema.Array(AgentThread))
const asEvents = Schema.decodeUnknownEffect(Schema.Array(AgentEvent))

export const makeStore = (sql: SqlClient.SqlClient) => {
  const record = (input: {
    readonly handle: string
    readonly at: number
    readonly kind: AgentEventKind
    readonly detail: string
    readonly threadId?: string
  }) =>
    Effect.andThen(
      sql`INSERT INTO agents_events (handle, at, kind, detail, thread_id) VALUES (${input.handle}, ${input.at}, ${input.kind}, ${input.detail}, ${input.threadId ?? null})`,
      sql`DELETE FROM agents_events WHERE handle = ${input.handle} AND id NOT IN (
            SELECT id FROM agents_events WHERE handle = ${input.handle} ORDER BY id DESC LIMIT ${agentLimits.events})`,
    ).pipe(Effect.asVoid, sql.withTransaction, Effect.mapError(storageFailure))

  return {
    record,

    /**
     * A turn of `handle` ran in `threadId`: the first one adds the thread (and a `thread` event), a later one moves its
     * last run. Older threads past the bound are pruned in the same transaction.
     */
    ranIn: (input: { readonly handle: string; readonly threadId: string; readonly title: string; readonly at: number }) =>
      Effect.gen(function* () {
        const existing = yield* sql`SELECT thread_id FROM agents_threads WHERE handle = ${input.handle} AND thread_id = ${input.threadId}`
        if (existing.length > 0) {
          yield* sql`UPDATE agents_threads SET last_run_at = ${input.at}, title = ${input.title} WHERE handle = ${input.handle} AND thread_id = ${input.threadId}`
          return false
        }
        yield* sql`INSERT INTO agents_threads (handle, thread_id, title, started_at, last_run_at)
          VALUES (${input.handle}, ${input.threadId}, ${input.title}, ${input.at}, ${input.at})`
        yield* sql`DELETE FROM agents_threads WHERE handle = ${input.handle} AND thread_id NOT IN (
            SELECT thread_id FROM agents_threads WHERE handle = ${input.handle} ORDER BY last_run_at DESC LIMIT ${agentLimits.threads})`

        return true
      }).pipe(
        sql.withTransaction,
        Effect.mapError(storageFailure),
        Effect.tap(added =>
          added ? record({ handle: input.handle, at: input.at, kind: 'thread', detail: input.title, threadId: input.threadId }) : Effect.void,
        ),
      ),

    threads: (input: { readonly handle: string; readonly limit: number }) =>
      Effect.gen(function* () {
        const rows = yield* sql`SELECT thread_id, title, started_at, last_run_at FROM agents_threads
          WHERE handle = ${input.handle} ORDER BY last_run_at DESC, thread_id ASC LIMIT ${input.limit}`.pipe(Effect.flatMap(decodeThreads))
        const [count] = yield* sql`SELECT COUNT(*) AS total, MAX(last_run_at) AS last FROM agents_threads WHERE handle = ${input.handle}`.pipe(
          Effect.flatMap(decodeCount),
        )
        const threads = yield* asThreads(
          rows.map(row => ({ threadId: row.thread_id, title: row.title, startedAt: row.started_at, lastRunAt: row.last_run_at })),
        )

        return { total: count?.total ?? 0, lastUsedAt: count?.last ?? null, threads }
      }).pipe(Effect.mapError(storageFailure)),

    events: (input: { readonly handle: string; readonly limit: number }) =>
      sql`SELECT id, at, kind, detail, thread_id FROM agents_events WHERE handle = ${input.handle} ORDER BY id DESC LIMIT ${input.limit}`.pipe(
        Effect.flatMap(decodeEvents),
        Effect.flatMap(rows => asEvents(rows.map(row => ({ id: row.id, at: row.at, kind: row.kind, detail: row.detail, threadId: row.thread_id })))),
        Effect.mapError(storageFailure),
      ),

    /** The agent is gone: its thread list goes with it; the history keeps the `removed` line. */
    forget: (handle: string) => sql`DELETE FROM agents_threads WHERE handle = ${handle}`.pipe(Effect.asVoid, Effect.mapError(storageFailure)),
  }
}

export type DirectoryStore = ReturnType<typeof makeStore>
