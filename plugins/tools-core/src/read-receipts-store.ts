import { migrate, type Migration } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ReadReceipt, ReadReceiptStore } from './read-ledger.ts'

/**
 * Read receipts outlive the process that took them (B1 of the daily-driver report, 2026-12-08): the CLI is one process
 * per command, so a turn that parks for approval ends its process, and `notre runs approve` resumes the run in a new one
 * where the read came back from the run journal instead of a live `fs.read`. Keeping the ledger only in memory made that
 * approved edit blind (`FileNotRead`, `never-read`), the default path dead-ending right after the first ask. The rows are
 * this thread's own: one per file it read, upserted, so a long thread keeps a row per path, not per read.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-read-receipts',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE IF NOT EXISTS read_receipts (
          owner TEXT NOT NULL,
          path TEXT NOT NULL,
          mtime INTEGER,
          size INTEGER NOT NULL,
          read_at INTEGER,
          PRIMARY KEY (owner, path)
        )`,
      ),
    ),
  },
  {
    id: '002-read-receipts-sha256',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`ALTER TABLE read_receipts ADD COLUMN sha256 TEXT`)),
  },
]

interface ReceiptRow {
  readonly path: string
  readonly mtime: number | null
  readonly size: number
  readonly read_at: number | null
  readonly sha256: string | null
}

/** A row back to a receipt: `mtime` absent and `readAt` absent are both "nothing was recorded", never 0. */
const receiptOf = (row: ReceiptRow): ReadReceipt => {
  const mtime = row.mtime === null ? undefined : row.mtime
  const size = BigInt(row.size)
  const sha256 = row.sha256 ?? ''
  return row.read_at === null ? { mtime, size, sha256 } : { mtime, size, sha256, readAt: row.read_at }
}

/** The table behind the in-memory ledger, so a receipt recorded in one process answers in the next. */
export const makeReadReceiptStore = Effect.fn('read receipts store')(function* (sql: SqlClient.SqlClient) {
  // The client is passed in as a value, so this effect needs no `SqlClient` in its environment: the plugin that owns
  // the ledger provides the store from the client it found, and a kernel without storage keeps receipts in memory.
  yield* migrate({ plugin: 'tools-core-read-receipts', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql))

  const store: ReadReceiptStore = {
    // A driver failure here is a broken installation store, not a tool-level answer: it surfaces as a defect, never as
    // a silently forgotten receipt that would refuse the next process's edit with the wrong reason.
    record: (owner, absolute, receipt) =>
      sql`INSERT INTO read_receipts (owner, path, mtime, size, read_at, sha256)
            VALUES (${owner}, ${absolute}, ${receipt.mtime ?? null}, ${Number(receipt.size)}, ${receipt.readAt ?? null}, ${receipt.sha256})
            ON CONFLICT (owner, path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, read_at = excluded.read_at, sha256 = excluded.sha256`.pipe(
        Effect.asVoid,
        Effect.orDie,
      ),
    receipt: (owner, absolute) =>
      sql<ReceiptRow>`SELECT path, mtime, size, read_at, sha256 FROM read_receipts WHERE owner = ${owner} AND path = ${absolute}`.pipe(
        Effect.map(rows => (rows[0] === undefined ? undefined : receiptOf(rows[0]))),
        Effect.orDie,
      ),
    all: owner =>
      sql<ReceiptRow>`SELECT path, mtime, size, read_at, sha256 FROM read_receipts WHERE owner = ${owner}`.pipe(
        Effect.map(rows => rows.map((row): readonly [string, ReadReceipt] => [row.path, receiptOf(row)])),
        Effect.orDie,
      ),
  }
  return store
})
