import { SqliteClient } from '@effect/sql-sqlite-bun'
import { withPragmas } from './pragmas.ts'

/** SQLite on Bun (bun:sqlite). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses. */
export const bun = (options: { readonly filename: string }) => withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds' }))
