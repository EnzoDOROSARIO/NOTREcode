import { Effect, Layer } from 'effect'
import type { SqliteLayer } from './threads-plugin.ts'

// Imported lazily so commands that never touch threads (e.g. `mao ops`) do not load the driver from sources.
// WAL stays off: a one-shot CLI process gains nothing from it and would leave -wal/-shm files next to the database.
export const nodeSqlite: SqliteLayer = filename =>
  Layer.unwrap(
    Effect.map(
      Effect.promise(() => import('@effect/sql-sqlite-node/SqliteClient')),
      driver => driver.layer({ filename, disableWAL: true }),
    ),
  )
