import type { StorageDriver } from '@maocode/storage'
import { SqlitePlatform } from '@maocode/storage/platform-sqlite'

/**
 * The driver layers this package offers: `SqlitePlatform.node` and `.bun` open a file with that platform's client,
 * `.open` picks between them, and `sqliteDriver` is `open`. They come from `@maocode/storage`'s `platform-sqlite`
 * module rather than from here because the last-known-good fallback opens a database before any plugin layer loads, so
 * the selection has to live where both may name it.
 */
export { SqlitePlatform } from '@maocode/storage/platform-sqlite'

/**
 * SQLite as a `@maocode/storage` driver: the database this platform opens — `node:sqlite` under Node, `bun:sqlite` under
 * Bun, a Durable Object's own storage through `@maocode/storage-sqlite/durable-object` — with WAL, a 5 s busy timeout,
 * foreign keys on, and the `storage.sqlite.synchronous` mode. The default driver (`storage.driver` unset).
 */
export const sqliteDriver: StorageDriver = { id: 'sqlite', open: SqlitePlatform.open }
