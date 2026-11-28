import { SqliteClient } from '@effect/sql-sqlite-node'
import { withPragmas } from './pragmas.ts'
import type { SqliteSynchronous } from './settings.ts'

/** SQLite on Node (node:sqlite underneath): WAL, a 5 s busy timeout for other processes, foreign keys on. `readonly` never writes the file. */
export const node = (options: { readonly filename: string; readonly readonly?: boolean; readonly synchronous?: SqliteSynchronous | undefined }) =>
  withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds', readonly: options.readonly }), options.synchronous)
