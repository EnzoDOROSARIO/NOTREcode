import type { StorageDriver } from '@maocode/storage'
import { platformSqlite } from './platform.ts'

/**
 * SQLite as a `@maocode/storage` driver: the database this platform opens — `node:sqlite` under Node, `bun:sqlite` under
 * Bun, a Durable Object's own storage through `@maocode/storage-sqlite/durable-object` — with WAL, a 5 s busy timeout,
 * foreign keys on, and the `storage.sqlite.synchronous` mode. The default driver (`storage.driver` unset).
 */
export const sqliteDriver: StorageDriver = { id: 'sqlite', open: platformSqlite }
