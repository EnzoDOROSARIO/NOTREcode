import { SqliteClient } from '@effect/sql-sqlite-bun'
import { withPragmas } from './pragmas.ts'
import type { SqliteSynchronous } from './settings.ts'

/** SQLite on Bun (bun:sqlite). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses. `readonly` never writes the file. */
export const bun = (options: { readonly filename: string; readonly readonly?: boolean; readonly synchronous?: SqliteSynchronous | undefined }) =>
  withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds', readonly: options.readonly }), options.synchronous)
