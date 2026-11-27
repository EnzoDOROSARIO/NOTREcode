import { Effect, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import { ThreadNotifyStorageFailed } from './contracts.ts'
import type { WatchEdge } from './watch-model.ts'

const EdgeRow = Schema.Struct({ subscriber_thread: Schema.String, target_thread: Schema.String })
const decodeEdges = Schema.decodeUnknownEffect(Schema.Array(EdgeRow))
const InsertedRow = Schema.Struct({ subscriber_thread: Schema.String })
const decodeInserted = Schema.decodeUnknownEffect(Schema.Array(InsertedRow))

const failure = (what: string) => (cause: unknown) =>
  new ThreadNotifyStorageFailed({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database (`mao doctor`), then retry.' })

export interface WatchStore {
  /** Every recorded edge, for the cycle check and for tests. */
  readonly edges: Effect.Effect<ReadonlyArray<WatchEdge>, ThreadNotifyStorageFailed>
  /** The threads that hear `target`'s turn ends, oldest first. */
  readonly subscribersOf: (target: string) => Effect.Effect<ReadonlyArray<string>, ThreadNotifyStorageFailed>
  /** The thread ends `subscriber` hears, for the reversal and for tests. */
  readonly targetsOf: (subscriber: string) => Effect.Effect<ReadonlyArray<string>, ThreadNotifyStorageFailed>
  /** Insert one edge; false when the pair was already recorded. */
  readonly subscribe: (input: {
    readonly subscriber: string
    readonly target: string
    readonly by: string
    readonly source: 'create' | 'prompt'
    readonly at: number
  }) => Effect.Effect<boolean, ThreadNotifyStorageFailed>
  /** Remove one edge; false when there was none. */
  readonly unsubscribe: (input: { readonly subscriber: string; readonly target: string }) => Effect.Effect<boolean, ThreadNotifyStorageFailed>
  /** Claim the one notice one subscriber gets for one turn: false when another process already claimed it. */
  readonly claimNotice: (input: {
    readonly runId: string
    readonly subscriber: string
    readonly target: string
    readonly at: number
  }) => Effect.Effect<boolean, ThreadNotifyStorageFailed>
  readonly noticeSent: (input: {
    readonly runId: string
    readonly subscriber: string
    readonly messageId: string
  }) => Effect.Effect<void, ThreadNotifyStorageFailed>
  /** Drop notice claims older than `before`: the table is bookkeeping, not history. */
  readonly pruneNotices: (before: number) => Effect.Effect<void, ThreadNotifyStorageFailed>
  readonly cursor: Effect.Effect<number | undefined, ThreadNotifyStorageFailed>
  readonly saveCursor: (cursor: number) => Effect.Effect<void, ThreadNotifyStorageFailed>
}

/** The subscriptions and notice claims this plugin owns; no other plugin reads these tables. */
export const makeWatchStore = (sql: SqlClient.SqlClient): WatchStore => ({
  edges: Effect.flatMap(sql`SELECT subscriber_thread, target_thread FROM thread_turn_watches`, decodeEdges).pipe(
    Effect.map(rows => rows.map(row => ({ subscriber: row.subscriber_thread, target: row.target_thread }))),
    Effect.mapError(failure('read subscriptions')),
  ),
  subscribersOf: (target: string) =>
    Effect.flatMap(
      sql`SELECT subscriber_thread, target_thread FROM thread_turn_watches WHERE target_thread = ${target} ORDER BY created_at, subscriber_thread`,
      decodeEdges,
    ).pipe(
      Effect.map(rows => rows.map(row => row.subscriber_thread)),
      Effect.mapError(failure('read subscriptions')),
    ),
  targetsOf: (subscriber: string) =>
    Effect.flatMap(
      sql`SELECT subscriber_thread, target_thread FROM thread_turn_watches WHERE subscriber_thread = ${subscriber} ORDER BY created_at, target_thread`,
      decodeEdges,
    ).pipe(
      Effect.map(rows => rows.map(row => row.target_thread)),
      Effect.mapError(failure('read subscriptions')),
    ),
  subscribe: input =>
    Effect.flatMap(
      sql`INSERT INTO thread_turn_watches (subscriber_thread, target_thread, created_at, created_by, source)
          VALUES (${input.subscriber}, ${input.target}, ${input.at}, ${input.by}, ${input.source})
          ON CONFLICT (subscriber_thread, target_thread) DO NOTHING
          RETURNING subscriber_thread`,
      decodeInserted,
    ).pipe(
      Effect.map(rows => rows.length > 0),
      Effect.mapError(failure('record a turn-end subscription')),
    ),
  unsubscribe: input =>
    sql`DELETE FROM thread_turn_watches WHERE subscriber_thread = ${input.subscriber} AND target_thread = ${input.target}`.pipe(
      Effect.mapError(failure('remove a turn-end subscription')),
      Effect.flatMap(() => sql<{ readonly changes: number }>`SELECT changes() AS changes`.pipe(Effect.mapError(failure('read the deleted count')))),
      Effect.map(rows => (rows[0]?.changes ?? 0) > 0),
    ),
  claimNotice: input =>
    Effect.flatMap(
      sql`INSERT INTO thread_turn_notices (run_id, subscriber_thread, target_thread, claimed_at)
          VALUES (${input.runId}, ${input.subscriber}, ${input.target}, ${input.at})
          ON CONFLICT (run_id, subscriber_thread) DO NOTHING
          RETURNING subscriber_thread`,
      decodeInserted,
    ).pipe(
      Effect.map(rows => rows.length > 0),
      Effect.mapError(failure('claim a turn-end notice')),
    ),
  noticeSent: input =>
    sql`UPDATE thread_turn_notices SET message_id = ${input.messageId} WHERE run_id = ${input.runId} AND subscriber_thread = ${input.subscriber}`.pipe(
      Effect.asVoid,
      Effect.mapError(failure('record the sent notice')),
    ),
  pruneNotices: before =>
    sql`DELETE FROM thread_turn_notices WHERE claimed_at < ${before}`.pipe(Effect.asVoid, Effect.mapError(failure('prune notice claims'))),
  cursor: sql<{ readonly cursor: number }>`SELECT cursor FROM thread_notify_state WHERE id = 1`.pipe(
    Effect.map(rows => rows[0]?.cursor),
    Effect.mapError(failure('read the notice cursor')),
  ),
  saveCursor: cursor =>
    sql`INSERT INTO thread_notify_state (id, cursor) VALUES (1, ${cursor}) ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor`.pipe(
      Effect.asVoid,
      Effect.mapError(failure('save the notice cursor')),
    ),
})
