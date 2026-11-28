import { SqliteClient } from '@effect/sql-sqlite-node'
import type { StorageOpenOptions } from '@maocode/storage'
import { withPragmas } from './pragmas.ts'

/** SQLite on Node (node:sqlite underneath): WAL, a 5 s busy timeout for other processes, foreign keys on. `readonly` never writes the file. */
export const node = (options: StorageOpenOptions) =>
  withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds', readonly: options.readonly }), options.synchronous)
