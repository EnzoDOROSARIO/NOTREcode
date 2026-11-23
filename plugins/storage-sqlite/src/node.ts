import { SqliteClient } from '@effect/sql-sqlite-node'
import { withPragmas } from './pragmas.ts'

/** SQLite on Node (node:sqlite underneath): WAL, a 5 s busy timeout for other processes, foreign keys on. */
export const node = (options: { readonly filename: string }) => withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds' }))
