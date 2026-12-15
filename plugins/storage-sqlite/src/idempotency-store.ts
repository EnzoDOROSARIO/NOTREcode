import { type IdempotencyRecord, IdempotencyStore, type IdempotencyStoreShape, idempotencyWindowMillis } from '@notrecode/kernel/idempotency'
import { type Migration, migrate } from '@notrecode/storage'
import { Cause, Effect, Layer, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-idempotency',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE TABLE idempotency (key TEXT PRIMARY KEY, at INTEGER NOT NULL, result TEXT NOT NULL)`),
    ),
  },
  {
    id: '002-idempotency-at',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`CREATE INDEX idempotency_at ON idempotency (at)`)),
  },
]

const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const unwritable = (what: string) => (cause: Cause.Cause<SqlError>) =>
  Effect.as(Effect.logWarning(`the idempotency store could not ${what}`, Cause.pretty(cause)), Option.none<IdempotencyRecord>())

/**
 * The idempotency answers of every write that carries a key, kept in this database so a repeat after a restart (or a
 * resend from another process) answers the first call's result instead of running it again: `IdempotencyStore` the
 * runtime provides to the kernel. Without it the kernel keeps answers in memory alone. Rows past the repeat window are
 * dropped as new ones are written, so the table stays within one window of writes.
 */
export const sqlIdempotencyStore: Layer.Layer<IdempotencyStore, SqlError, SqlClient.SqlClient> = Layer.effect(
  IdempotencyStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'idempotency-store', migrations })
    const store: IdempotencyStoreShape = {
      get: key =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly at: number; readonly result: string }>`SELECT at, result FROM idempotency WHERE key = ${key}`

          return Option.map(decodeResult(row?.result ?? ''), result => ({ at: row?.at ?? 0, result }))
        }).pipe(Effect.catchCause(unwritable('be read'))),
      put: (key, record) =>
        sql`INSERT INTO idempotency (key, at, result) VALUES (${key}, ${record.at}, ${JSON.stringify(record.result)})
          ON CONFLICT (key) DO UPDATE SET at = ${record.at}, result = excluded.result`.pipe(
          Effect.andThen(sql`DELETE FROM idempotency WHERE at < ${record.at - idempotencyWindowMillis}`),
          Effect.asVoid,
          Effect.catchCause(unwritable('be written')),
        ),
    }

    return store
  }),
)
