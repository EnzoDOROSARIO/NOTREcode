import type { Migration } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Checkpoint, CheckpointRepo, CheckpointNotFound, CheckpointStorageFailure } from './contracts.ts'

/** One recorded file: path relative to the checkpoint's root, content hash and size. */
export interface StoredFile {
  readonly path: string
  readonly hash: string
  readonly size: number
}

export interface StoredBlob {
  readonly hash: string
  readonly bytes: Uint8Array
}

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-checkpoints',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE checkpoints (
            id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL,
            message_seq INTEGER NOT NULL,
            kind TEXT NOT NULL,
            project TEXT,
            workspace_path TEXT,
            jj_operation_id TEXT,
            jj_change_id TEXT,
            jj_commit_id TEXT,
            file_count INTEGER NOT NULL,
            byte_count INTEGER NOT NULL,
            truncated INTEGER NOT NULL,
            label TEXT,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE INDEX checkpoints_by_thread ON checkpoints (thread_id, created_at DESC)`,
          sql`CREATE TABLE checkpoint_files (
            checkpoint_id TEXT NOT NULL,
            path TEXT NOT NULL,
            hash TEXT NOT NULL,
            size INTEGER NOT NULL,
            PRIMARY KEY (checkpoint_id, path)
          )`,
          sql`CREATE TABLE checkpoint_blobs (
            hash TEXT PRIMARY KEY,
            size INTEGER NOT NULL,
            content BLOB NOT NULL
          )`,
        ]),
      ),
    ),
  },
  {
    // A workspace that spans several repositories records one commit id per repository; a single JJ workspace keeps no
    // rows and pays nothing: its own columns describe it.
    id: '002-checkpoint-repos',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE checkpoints ADD COLUMN repos TEXT`)),
  },
  {
    // The `agent.turn` run a checkpoint was taken for, so `checkpoints.diff { since: { turn } }` resolves it exactly.
    id: '003-checkpoint-run',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE checkpoints ADD COLUMN run_id TEXT`)),
  },
]

const CheckpointRow = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  message_seq: Schema.Number,
  run_id: Schema.NullOr(Schema.String),
  kind: Schema.String,
  repos: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  workspace_path: Schema.NullOr(Schema.String),
  jj_operation_id: Schema.NullOr(Schema.String),
  jj_change_id: Schema.NullOr(Schema.String),
  jj_commit_id: Schema.NullOr(Schema.String),
  file_count: Schema.Number,
  byte_count: Schema.Number,
  truncated: Schema.Number,
  label: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
})

const FileRow = Schema.Struct({ path: Schema.String, hash: Schema.String, size: Schema.Number })

const decodeCheckpoints = Schema.decodeUnknownEffect(Schema.Array(CheckpointRow))
const decodeFiles = Schema.decodeUnknownEffect(Schema.Array(FileRow))
const DecodedRepos = Schema.fromJsonString(Schema.Array(CheckpointRepo))

const storageFailure = (cause: { readonly message: string }) =>
  new CheckpointStorageFailure({
    message: `checkpoint storage failed: ${cause.message}`,
    hint: 'Check that the database file is writable and not held by another process, then retry.',
  })

const failStorage = (cause: { readonly message: string }) => Effect.fail(storageFailure(cause))

const kindOf = (kind: string): Checkpoint['kind'] => (kind === 'jj' ? 'jj' : kind === 'repos' ? 'repos' : 'blobs')

/** A row written before the repos column existed has no JSON there: an empty list is the right answer. */
const reposOf = (value: string | null): ReadonlyArray<CheckpointRepo> => {
  if (value === null || value.trim() === '') return []
  return Option.getOrElse(Schema.decodeUnknownOption(DecodedRepos)(value), () => [])
}

const toCheckpoint = (row: typeof CheckpointRow.Type): Checkpoint => ({
  id: row.id,
  threadId: row.thread_id,
  messageSeq: row.message_seq,
  runId: row.run_id,
  kind: kindOf(row.kind),
  repos: reposOf(row.repos),
  project: row.project,
  workspacePath: row.workspace_path,
  jjOperationId: row.jj_operation_id,
  jjChangeId: row.jj_change_id,
  jjCommitId: row.jj_commit_id,
  fileCount: row.file_count,
  byteCount: row.byte_count,
  truncated: row.truncated === 1,
  label: row.label,
  createdAt: row.created_at,
})

const fields = (sql: SqlClient.SqlClient) =>
  sql.literal(
    'id, thread_id, message_seq, run_id, kind, repos, project, workspace_path, jj_operation_id, jj_change_id, jj_commit_id, file_count, byte_count, truncated, label, created_at',
  )

/** Checkpoints a thread keeps by default; an insert past it drops the oldest with the blobs no other checkpoint uses. */
export const defaultMaxPerThread = 100

/** SQL for checkpoints, their file lists and the content-addressed blob store. */
export const makeStore = (sql: SqlClient.SqlClient, retention: { readonly maxPerThread: number } = { maxPerThread: defaultMaxPerThread }) => {
  const columns = fields(sql)
  const checkpointRows = (query: Effect.Effect<ReadonlyArray<unknown>, { readonly message: string }>) =>
    query.pipe(
      Effect.flatMap(decodeCheckpoints),
      Effect.mapError(storageFailure),
      Effect.map(rows => rows.map(toCheckpoint)),
    )

  return {
    /**
     * A checkpoint, its file list and its blobs in one transaction: a rewind never sees a half-written checkpoint. The
     * same transaction applies the per-thread retention, so the store never holds more than `maxPerThread` per thread.
     */
    insert: (input: { readonly checkpoint: Checkpoint; readonly files: ReadonlyArray<StoredFile>; readonly blobs: ReadonlyArray<StoredBlob> }) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const repos = input.checkpoint.repos.length === 0 ? null : JSON.stringify(input.checkpoint.repos)
            yield* sql`INSERT INTO checkpoints (${columns})
              VALUES (${input.checkpoint.id}, ${input.checkpoint.threadId}, ${input.checkpoint.messageSeq}, ${input.checkpoint.runId}, ${input.checkpoint.kind}, ${repos}, ${input.checkpoint.project}, ${input.checkpoint.workspacePath}, ${input.checkpoint.jjOperationId}, ${input.checkpoint.jjChangeId}, ${input.checkpoint.jjCommitId}, ${input.checkpoint.fileCount}, ${input.checkpoint.byteCount}, ${input.checkpoint.truncated ? 1 : 0}, ${input.checkpoint.label}, ${input.checkpoint.createdAt})`
            // Blobs first: the file rows reference content that must already be stored.
            yield* Effect.forEach(
              input.blobs,
              blob => sql`INSERT INTO checkpoint_blobs (hash, size, content) VALUES (${blob.hash}, ${blob.bytes.length}, ${blob.bytes}) ON CONFLICT DO NOTHING`,
              { discard: true },
            )
            yield* Effect.forEach(
              input.files,
              file =>
                sql`INSERT INTO checkpoint_files (checkpoint_id, path, hash, size) VALUES (${input.checkpoint.id}, ${file.path}, ${file.hash}, ${file.size})`,
              { discard: true },
            )
            const dropped = yield* sql<{ readonly id: string }>`DELETE FROM checkpoints WHERE thread_id = ${input.checkpoint.threadId} AND id IN (
                SELECT id FROM checkpoints WHERE thread_id = ${input.checkpoint.threadId} ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ${retention.maxPerThread}
              ) RETURNING id`
            if (dropped.length === 0) return
            const ids = sql.in(dropped.map(row => row.id))
            // Only what a dropped checkpoint held can have lost its last user, and most of that is unchanged in this one. A
            // JJ checkpoint holds no file at all, so a thread past its limit then asks neither table anything more.
            const released = yield* sql<{ readonly hash: string }>`SELECT DISTINCT hash FROM checkpoint_files WHERE checkpoint_id IN ${ids}
              AND hash NOT IN (SELECT hash FROM checkpoint_files WHERE checkpoint_id = ${input.checkpoint.id})`
            yield* sql`DELETE FROM checkpoint_files WHERE checkpoint_id IN ${ids}`
            if (released.length === 0) return
            const hashes = JSON.stringify(released.map(row => row.hash))
            yield* sql`DELETE FROM checkpoint_blobs WHERE hash IN (SELECT value FROM json_each(${hashes})
              EXCEPT SELECT hash FROM checkpoint_files WHERE hash IN (SELECT value FROM json_each(${hashes})))`
          }),
        )
        .pipe(Effect.as(input.checkpoint), Effect.catchTag('SqlError', failStorage)),

    list: (threadId: string, limit: number) =>
      checkpointRows(sql`SELECT ${columns} FROM checkpoints WHERE thread_id = ${threadId} ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`),

    find: (checkpointId: string) =>
      checkpointRows(sql`SELECT ${columns} FROM checkpoints WHERE id = ${checkpointId}`).pipe(Effect.map(rows => Option.fromIterable(rows))),

    get: (checkpointId: string) =>
      Effect.gen(function* () {
        const rows = yield* checkpointRows(sql`SELECT ${columns} FROM checkpoints WHERE id = ${checkpointId}`)
        const [found] = rows
        if (found === undefined)
          return yield* new CheckpointNotFound({
            checkpointId,
            hint: 'List the thread with `checkpoints.list { threadId }` and rewind one of the ids it returns.',
          })

        return found
      }),

    /** A checkpoint already recorded at this thread seq: a resumed turn captures nothing new. */
    has: (threadId: string, messageSeq: number) =>
      sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM checkpoints WHERE thread_id = ${threadId} AND message_seq = ${messageSeq}`.pipe(
        Effect.map(rows => (rows[0]?.count ?? 0) > 0),
        Effect.catchTag('SqlError', failStorage),
      ),

    /** The newest checkpoint taken at or before a message seq: the baseline of a diff since that message. */
    latestAtOrBefore: (threadId: string, messageSeq: number) =>
      checkpointRows(
        sql`SELECT ${columns} FROM checkpoints WHERE thread_id = ${threadId} AND message_seq <= ${messageSeq} ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      ).pipe(Effect.map(rows => Option.fromIterable(rows))),

    /** The checkpoint recorded at the start of an agent turn. */
    findByRun: (runId: string) =>
      checkpointRows(sql`SELECT ${columns} FROM checkpoints WHERE run_id = ${runId} ORDER BY created_at DESC, rowid DESC LIMIT 1`).pipe(
        Effect.map(rows => Option.fromIterable(rows)),
      ),

    /** The newest checkpoint taken at or before an instant: the fallback of a diff since a turn whose capture failed. */
    latestBefore: (threadId: string, at: number) =>
      checkpointRows(
        sql`SELECT ${columns} FROM checkpoints WHERE thread_id = ${threadId} AND created_at <= ${at} ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      ).pipe(Effect.map(rows => Option.fromIterable(rows))),

    files: (checkpointId: string) =>
      sql`SELECT path, hash, size FROM checkpoint_files WHERE checkpoint_id = ${checkpointId} ORDER BY path`.pipe(
        Effect.flatMap(decodeFiles),
        Effect.mapError(storageFailure),
      ),

    blob: (hash: string) =>
      sql<{ readonly content: Uint8Array }>`SELECT content FROM checkpoint_blobs WHERE hash = ${hash}`.pipe(
        Effect.map(rows => Option.fromNullishOr(rows[0]?.content)),
        Effect.map(Option.filter((content): content is Uint8Array => content instanceof Uint8Array)),
        Effect.mapError(storageFailure),
      ),
  }
}

export type CheckpointStore = ReturnType<typeof makeStore>
