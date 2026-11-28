import { SqliteClient } from '@effect/sql-sqlite-bun'
import type { StorageOpenOptions } from '@maocode/storage'
import { withPragmas } from './pragmas.ts'

/** SQLite on Bun (bun:sqlite). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses. `readonly` never writes the file. */
export const bun = (options: StorageOpenOptions) =>
  withPragmas(SqliteClient.layer({ filename: options.filename, busyTimeout: '5 seconds', readonly: options.readonly }), options.synchronous)
