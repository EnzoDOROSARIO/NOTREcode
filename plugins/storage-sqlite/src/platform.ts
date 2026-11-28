import { Effect, Layer } from 'effect'
import type { SqlClient } from 'effect/sql'
import type { SqliteSynchronous } from './settings.ts'

interface SqliteDriverOptions {
  readonly filename: string
  readonly readonly?: boolean
  readonly synchronous?: SqliteSynchronous | undefined
}

/**
 * The SQLite driver this process opens, imported on demand so neither platform loads the other's: `bun:sqlite` under Bun,
 * `node:sqlite` under Node. Bun's `node:sqlite` is built with `SQLITE_OMIT_LOAD_EXTENSION` and refuses the `allowExtension`
 * option the Node driver always passes, so a Bun process that opened through the Node driver died with `Failed to open
 * database` before its first query (a compiled `mao`'s core profile, and its supervisor daemon, both ran as a Bun binary).
 */
export const platformSqlite = (options: SqliteDriverOptions): Layer.Layer<SqlClient.SqlClient, unknown> =>
  'Bun' in globalThis
    ? Layer.unwrap(Effect.promise(() => import('./bun.ts')).pipe(Effect.map(driver => driver.bun(options))))
    : Layer.unwrap(Effect.promise(() => import('./node.ts')).pipe(Effect.map(driver => driver.node(options))))
