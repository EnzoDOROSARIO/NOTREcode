import { CurrentInvocation } from '@maocode/kernel'
import { Clock, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { WorkstreamFailure } from './contracts.ts'

/**
 * The board's change history as the workstream operations make it (docs/research/workstream-history-2026-12-11.md):
 * one row per changed field of one item, with who made it, from which surface, in which thread, old → new. The
 * operations append only after their write succeeded, so a preview or a refused call leaves nothing.
 */

/** One field of one item that a call changed. */
export interface FieldChange {
  readonly item: string
  readonly field: string
  readonly before: string | null
  readonly after: string | null
}

/** The fields of an ask a history row follows, each as the one string a row prints. */
const askFields = (ask: {
  readonly text: string
  readonly state: string
  readonly answer: string | null
  readonly revs: ReadonlyArray<string>
  readonly dupe: string | null
  readonly reason: string | null
  readonly questions: ReadonlyArray<{ readonly decision: { readonly option: string; readonly by: string; readonly date: string } | null }>
}): ReadonlyArray<readonly [string, string | null]> => [
  ['text', ask.text],
  ['state', ask.state],
  ['answer', ask.answer],
  ['revs', ask.revs.length === 0 ? null : ask.revs.join(' ')],
  ['dupe', ask.dupe],
  ['reason', ask.reason],
  ...ask.questions.map(
    (question, index) =>
      [`decision ${String(index + 1)}`, question.decision === null ? null : `${question.decision.option} by ${question.decision.by}`] as const,
  ),
]

/** What changed between two snapshots of one ask, in field order. */
const askChanges = (input: { readonly item: string; readonly before: ReturnType<typeof askFields>; readonly after: ReturnType<typeof askFields> }) => {
  const before = new Map(input.before)
  return input.after.flatMap(([field, value]): ReadonlyArray<FieldChange> => {
    const old = before.get(field) ?? null
    return old === value ? [] : [{ item: input.item, field, before: old, after: value }]
  })
}

const migration = {
  id: '003-workstream-history',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(
      sql`CREATE TABLE workstream_history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        root TEXT NOT NULL,
        item TEXT NOT NULL,
        field TEXT NOT NULL,
        before TEXT,
        after TEXT,
        operation TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        on_behalf_of TEXT,
        channel TEXT,
        thread TEXT
      )`,
    ),
  ),
}

const storageFailure = (cause: { readonly message: string }) =>
  new WorkstreamFailure({
    message: `the workstream history could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

const makeStore = (sql: SqlClient.SqlClient) => {
  /**
   * Appends what one call changed, as its caller: the participant, whoever it acts for, the surface and the thread. A
   * failed append is logged and never fails the call, whose write already happened.
   */
  const record = (input: { readonly root: string; readonly operation: string; readonly changes: ReadonlyArray<FieldChange> }) =>
    Effect.gen(function* () {
      if (input.changes.length === 0) return
      const invocation = yield* CurrentInvocation
      const at = yield* Clock.currentTimeMillis
      const actor = invocation.participant
      yield* sql
        .withTransaction(
          Effect.forEach(
            input.changes,
            change =>
              sql`INSERT INTO workstream_history (at, root, item, field, before, after, operation, actor_kind, actor_id, on_behalf_of, channel, thread)
                VALUES (${at}, ${input.root}, ${change.item}, ${change.field}, ${change.before}, ${change.after}, ${input.operation},
                        ${actor.kind}, ${actor.id}, ${actor.onBehalfOf?.id ?? null}, ${invocation.channel ?? null}, ${invocation.scope.thread ?? null})`,
            { discard: true },
          ),
        )
        .pipe(Effect.mapError(storageFailure))
    }).pipe(
      Effect.catchTag('WorkstreamFailure', failure => Effect.logWarning(`workstream history not recorded for ${input.operation}: ${failure.message}`)),
      Effect.withSpan('workstream history record', { attributes: { operation: input.operation, changes: input.changes.length } }),
    )
  return { record }
}

export const WorkstreamHistory = { askFields, askChanges, migration, makeStore }
