import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { PlanItem, PlanStorageFailure } from './contracts.ts'
import type { PlanWrite } from './progress.ts'

/**
 * DSH folded `todo/write` session events on read; maocode has no such event, so each `todos.write` is a row. Only the
 * tail a lineage can reach is read (`historyLimit`), so a long thread's plan stays a bounded read.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-agent-plan-writes',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE agent_plan_writes (
          thread_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          time INTEGER NOT NULL,
          todos TEXT NOT NULL,
          PRIMARY KEY (thread_id, seq)
        )`,
      ),
    ),
  },
]

const Row = Schema.Struct({ time: Schema.Number, todos: Schema.String })
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row))
/** Stored lists go through the contract, so a hand-edited row cannot enter a plan. */
const decodeTodos = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(PlanItem)))
const encodeTodos = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(PlanItem)))

const storageFailure = (cause: { readonly message: string }) =>
  new PlanStorageFailure({
    message: `the plan could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

export const makePlanStore = (sql: SqlClient.SqlClient, historyLimit: number) => {
  /** Oldest first, at most `historyLimit` of the newest writes. */
  const recent = (threadId: string) =>
    sql`SELECT time, todos FROM (SELECT seq, time, todos FROM agent_plan_writes WHERE thread_id = ${threadId} ORDER BY seq DESC LIMIT ${historyLimit}) ORDER BY seq`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(rows => Effect.forEach(rows, row => Effect.map(decodeTodos(row.todos), (todos): PlanWrite => ({ time: row.time, todos })))),
      Effect.mapError(storageFailure),
    )
  const count = (threadId: string) =>
    sql<{ readonly writes: number }>`SELECT COUNT(*) AS writes FROM agent_plan_writes WHERE thread_id = ${threadId}`.pipe(
      Effect.map(rows => rows[0]?.writes ?? 0),
      Effect.mapError(storageFailure),
    )
  const append = (threadId: string, write: PlanWrite) =>
    Effect.flatMap(
      encodeTodos(write.todos),
      todos =>
        sql`INSERT INTO agent_plan_writes (thread_id, seq, time, todos)
          VALUES (${threadId}, (SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_plan_writes WHERE thread_id = ${threadId}), ${write.time}, ${todos})`,
    ).pipe(Effect.asVoid, Effect.mapError(storageFailure))
  return { recent, count, append }
}
