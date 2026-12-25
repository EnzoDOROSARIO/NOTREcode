import { type Migration, migrate } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Contributor, DoneWhen, type Task, TaskFailure, TaskState, Verification } from './contracts.ts'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-task-collab',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE collab_tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            pool TEXT NOT NULL,
            verification TEXT NOT NULL,
            max_contributors INTEGER NOT NULL,
            state TEXT NOT NULL,
            published_by_id TEXT NOT NULL,
            published_by_kind TEXT NOT NULL,
            published_at INTEGER NOT NULL,
            completed_at INTEGER
          )`,
          sql`CREATE TABLE collab_contributors (
            task TEXT NOT NULL,
            participant_id TEXT NOT NULL,
            participant_kind TEXT NOT NULL,
            claimed_at INTEGER NOT NULL,
            until INTEGER NOT NULL,
            PRIMARY KEY (task, participant_id)
          )`,
          sql`CREATE TABLE collab_contributions (
            id TEXT PRIMARY KEY,
            task TEXT NOT NULL,
            participant_id TEXT NOT NULL,
            participant_kind TEXT NOT NULL,
            summary TEXT NOT NULL,
            ref TEXT,
            at INTEGER NOT NULL,
            receipt TEXT NOT NULL
          )`,
          sql`CREATE INDEX collab_contributions_task ON collab_contributions (task, at)`,
          sql`CREATE TABLE collab_verifications (
            id TEXT PRIMARY KEY,
            task TEXT NOT NULL,
            attempt INTEGER NOT NULL,
            passed INTEGER NOT NULL,
            output TEXT NOT NULL,
            thread TEXT,
            at INTEGER NOT NULL,
            receipt TEXT NOT NULL
          )`,
          sql`CREATE INDEX collab_verifications_task ON collab_verifications (task, attempt)`,
          sql`CREATE TABLE collab_receipts (
            id TEXT PRIMARY KEY,
            task TEXT NOT NULL,
            kind TEXT NOT NULL,
            subject TEXT NOT NULL,
            participant_id TEXT NOT NULL,
            participant_kind TEXT NOT NULL,
            text TEXT NOT NULL,
            at INTEGER NOT NULL,
            signer TEXT NOT NULL,
            signature TEXT NOT NULL
          )`,
          sql`CREATE INDEX collab_receipts_task ON collab_receipts (task, at)`,
        ],
        { discard: true },
      ),
    ),
  },
  {
    id: '002-task-collab-done-when',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`ALTER TABLE collab_tasks ADD COLUMN done_when TEXT NOT NULL DEFAULT 'review'`),
    ),
  },
]

const TaskRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  pool: Schema.fromJsonString(Schema.Array(Schema.String)),
  verification: Schema.fromJsonString(Verification),
  max_contributors: Schema.Number,
  done_when: DoneWhen,
  state: TaskState,
  published_by_id: Schema.String,
  published_by_kind: Schema.String,
  published_at: Schema.Number,
  completed_at: Schema.NullOr(Schema.Number),
  active: Schema.Number,
  contributions: Schema.Number,
  last_passed: Schema.NullOr(Schema.Number),
})
const decodeTasks = Schema.decodeUnknownEffect(Schema.Array(TaskRow))
const encodeVerification = Schema.encodeSync(Schema.fromJsonString(Verification))

const ContributorRow = Schema.Struct({
  task: Schema.String,
  participant_id: Schema.String,
  participant_kind: Schema.String,
  claimed_at: Schema.Number,
  until: Schema.Number,
})
const decodeContributors = Schema.decodeUnknownEffect(Schema.Array(ContributorRow))

const ContributionRow = Schema.Struct({
  id: Schema.String,
  task: Schema.String,
  participant_id: Schema.String,
  participant_kind: Schema.String,
  summary: Schema.String,
  ref: Schema.NullOr(Schema.String),
  at: Schema.Number,
  receipt: Schema.String,
})
const decodeContributions = Schema.decodeUnknownEffect(Schema.Array(ContributionRow))

const VerificationRow = Schema.Struct({
  id: Schema.String,
  task: Schema.String,
  attempt: Schema.Number,
  passed: Schema.Number,
  output: Schema.String,
  thread: Schema.NullOr(Schema.String),
  at: Schema.Number,
  receipt: Schema.String,
})
const decodeVerifications = Schema.decodeUnknownEffect(Schema.Array(VerificationRow))

const ReceiptSqlRow = Schema.Struct({
  id: Schema.String,
  task: Schema.String,
  kind: Schema.Literals(['contribution', 'verification']),
  subject: Schema.String,
  participant_id: Schema.String,
  participant_kind: Schema.String,
  text: Schema.String,
  at: Schema.Number,
  signer: Schema.String,
  signature: Schema.String,
})
const decodeReceipts = Schema.decodeUnknownEffect(Schema.Array(ReceiptSqlRow))

/** A signed receipt as stored: the body plus its signature (`verified` is computed on read). */
export interface ReceiptRow {
  readonly id: string
  readonly task: string
  readonly kind: 'contribution' | 'verification'
  readonly subject: string
  readonly participant: { readonly id: string; readonly kind: string }
  readonly text: string
  readonly at: number
  readonly signer: string
  readonly signature: string
}

const storage = (what: string) => (cause: unknown) =>
  new TaskFailure({ message: `${what}: ${String(cause)}`, hint: 'Check the installation database (notre doctor), then retry.' })

export const makeStore = Effect.gen(function* () {
  yield* migrate({ plugin: 'task-collab', migrations })
  const sql = yield* SqlClient.SqlClient

  /** Tasks with their live counts; `now` decides which contributor claims are still active. */
  const select = (input: { readonly id?: string; readonly state?: Task['state']; readonly now: number }) =>
    Effect.flatMap(
      sql`SELECT t.*,
          (SELECT COUNT(*) FROM collab_contributors c WHERE c.task = t.id AND c.until > ${input.now}) AS active,
          (SELECT COUNT(*) FROM collab_contributions k WHERE k.task = t.id) AS contributions,
          (SELECT v.passed FROM collab_verifications v WHERE v.task = t.id ORDER BY v.attempt DESC LIMIT 1) AS last_passed
        FROM collab_tasks t
        WHERE ${input.id === undefined ? sql`1 = 1` : sql`t.id = ${input.id}`} AND ${input.state === undefined ? sql`1 = 1` : sql`t.state = ${input.state}`}
        ORDER BY t.published_at DESC, t.id`,
      decodeTasks,
    ).pipe(
      Effect.map(rows =>
        rows.map((row): Task => ({
          id: row.id,
          title: row.title,
          pool: row.pool,
          verification: row.verification,
          maxContributors: row.max_contributors,
          doneWhen: row.done_when,
          state: row.state,
          publishedBy: { id: row.published_by_id, kind: row.published_by_kind },
          publishedAt: row.published_at,
          completedAt: row.completed_at,
          activeContributors: row.active,
          contributions: row.contributions,
          lastVerification: row.last_passed === null ? null : row.last_passed === 1 ? 'passed' : 'failed',
        })),
      ),
      Effect.mapError(storage('read tasks')),
    )

  const task = (id: string, now: number) => Effect.map(select({ id, now }), rows => Option.fromUndefinedOr(rows[0]))
  const tasks = (input: { readonly state: Task['state'] | undefined; readonly now: number }) =>
    select(input.state === undefined ? { now: input.now } : { state: input.state, now: input.now })

  /** Publishing again after a cancel replaces the cancelled task (its contributions and receipts stay). */
  const saveTask = (input: {
    readonly id: string
    readonly title: string
    readonly pool: ReadonlyArray<string>
    readonly verification: Task['verification']
    readonly maxContributors: number
    readonly doneWhen: Task['doneWhen']
    readonly publishedBy: { readonly id: string; readonly kind: string }
    readonly at: number
  }) =>
    sql`INSERT INTO collab_tasks (id, title, pool, verification, max_contributors, done_when, state, published_by_id, published_by_kind, published_at)
      VALUES (${input.id}, ${input.title}, ${JSON.stringify(input.pool)}, ${encodeVerification(input.verification)}, ${input.maxContributors}, ${input.doneWhen}, 'open',
        ${input.publishedBy.id}, ${input.publishedBy.kind}, ${input.at})
      ON CONFLICT (id) DO UPDATE SET title = excluded.title, pool = excluded.pool, verification = excluded.verification,
        max_contributors = excluded.max_contributors, done_when = excluded.done_when, state = 'open', published_by_id = excluded.published_by_id,
        published_by_kind = excluded.published_by_kind, published_at = excluded.published_at, completed_at = NULL`.pipe(
      Effect.asVoid,
      Effect.mapError(storage('record task')),
    )

  /** Compare-and-set on the state; true when this call moved it. */
  const setState = (input: { readonly id: string; readonly from: Task['state']; readonly to: Task['state']; readonly at?: number }) =>
    Effect.gen(function* () {
      const completed = input.to === 'completed' ? (input.at ?? null) : null
      const rows = yield* sql`UPDATE collab_tasks SET state = ${input.to}, completed_at = COALESCE(${completed}, completed_at)
        WHERE id = ${input.id} AND state = ${input.from} RETURNING id`

      return rows.length > 0
    }).pipe(Effect.mapError(storage('update task')))

  // `rowid` keeps rows of the same millisecond in the order they were written, here and in the lists below.
  const contributors = (taskId: string) =>
    Effect.flatMap(sql`SELECT * FROM collab_contributors WHERE task = ${taskId} ORDER BY claimed_at, rowid`, decodeContributors).pipe(
      Effect.map(rows =>
        rows.map((row): Contributor => ({
          task: row.task,
          participant: { id: row.participant_id, kind: row.participant_kind },
          claimedAt: row.claimed_at,
          until: row.until,
        })),
      ),
      Effect.mapError(storage('read contributors')),
    )

  const saveContributor = (row: Contributor) =>
    sql`INSERT INTO collab_contributors (task, participant_id, participant_kind, claimed_at, until)
      VALUES (${row.task}, ${row.participant.id}, ${row.participant.kind}, ${row.claimedAt}, ${row.until})
      ON CONFLICT (task, participant_id) DO UPDATE SET until = excluded.until`.pipe(
      Effect.mapError(storage('record claim')),
      Effect.andThen(contributors(row.task)),
      Effect.map(rows => rows.find(each => each.participant.id === row.participant.id) ?? row),
    )

  const contributions = (taskId: string) =>
    Effect.flatMap(sql`SELECT * FROM collab_contributions WHERE task = ${taskId} ORDER BY at, rowid`, decodeContributions).pipe(
      Effect.map(rows =>
        rows.map(row => ({
          id: row.id,
          task: row.task,
          participant: { id: row.participant_id, kind: row.participant_kind },
          summary: row.summary,
          ref: row.ref,
          at: row.at,
          receipt: row.receipt,
        })),
      ),
      Effect.mapError(storage('read contributions')),
    )

  const saveContribution = (row: {
    readonly id: string
    readonly task: string
    readonly participant: { readonly id: string; readonly kind: string }
    readonly summary: string
    readonly ref: string | null
    readonly at: number
    readonly receipt: string
  }) =>
    sql`INSERT INTO collab_contributions (id, task, participant_id, participant_kind, summary, ref, at, receipt)
      VALUES (${row.id}, ${row.task}, ${row.participant.id}, ${row.participant.kind}, ${row.summary}, ${row.ref}, ${row.at}, ${row.receipt})`.pipe(
      Effect.asVoid,
      Effect.mapError(storage('record contribution')),
    )

  const verifications = (taskId: string) =>
    Effect.flatMap(sql`SELECT * FROM collab_verifications WHERE task = ${taskId} ORDER BY attempt`, decodeVerifications).pipe(
      Effect.map(rows =>
        rows.map(row => ({
          id: row.id,
          task: row.task,
          attempt: row.attempt,
          passed: row.passed === 1,
          output: row.output,
          thread: row.thread,
          at: row.at,
          receipt: row.receipt,
        })),
      ),
      Effect.mapError(storage('read verifications')),
    )

  const saveVerification = (row: {
    readonly id: string
    readonly task: string
    readonly attempt: number
    readonly passed: boolean
    readonly output: string
    readonly thread: string | null
    readonly at: number
    readonly receipt: string
  }) =>
    sql`INSERT INTO collab_verifications (id, task, attempt, passed, output, thread, at, receipt)
      VALUES (${row.id}, ${row.task}, ${row.attempt}, ${row.passed ? 1 : 0}, ${row.output}, ${row.thread}, ${row.at}, ${row.receipt})`.pipe(
      Effect.asVoid,
      Effect.mapError(storage('record verification')),
    )

  const receipts = (taskId: string) =>
    Effect.flatMap(sql`SELECT * FROM collab_receipts WHERE task = ${taskId} ORDER BY at, rowid`, decodeReceipts).pipe(
      Effect.map(rows =>
        rows.map((row): ReceiptRow => ({
          id: row.id,
          task: row.task,
          kind: row.kind,
          subject: row.subject,
          participant: { id: row.participant_id, kind: row.participant_kind },
          text: row.text,
          at: row.at,
          signer: row.signer,
          signature: row.signature,
        })),
      ),
      Effect.mapError(storage('read receipts')),
    )

  const saveReceipt = (row: ReceiptRow) =>
    sql`INSERT INTO collab_receipts (id, task, kind, subject, participant_id, participant_kind, text, at, signer, signature)
      VALUES (${row.id}, ${row.task}, ${row.kind}, ${row.subject}, ${row.participant.id}, ${row.participant.kind}, ${row.text}, ${row.at}, ${row.signer}, ${row.signature})`.pipe(
      Effect.asVoid,
      Effect.mapError(storage('record receipt')),
    )

  return {
    task,
    tasks,
    saveTask,
    setState,
    contributors,
    saveContributor,
    contributions,
    saveContribution,
    verifications,
    saveVerification,
    receipts,
    saveReceipt,
  }
})
