import type { StorageDriver } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'

/**
 * The driver layers this package offers: `SqlitePlatform.node` and `.bun` open a file with that platform's client,
 * `.open` picks between them, and `sqliteDriver` is `open`. They come from `@notrecode/storage`'s `platform-sqlite`
 * module rather than from here because the last-known-good fallback opens a database before any plugin layer loads, so
 * the selection has to live where both may name it.
 */
export { SqlitePlatform } from '@notrecode/storage/platform-sqlite'

/**
 * SQLite as a `@notrecode/storage` driver: the database this platform opens — `node:sqlite` under Node, `bun:sqlite` under
 * Bun, a Durable Object's own storage through `@notrecode/storage-sqlite/durable-object` — with WAL, a 5 s busy timeout,
 * foreign keys on, and the `storage.sqlite.synchronous` mode. The default driver (`storage.driver` unset).
 */
export const sqliteDriver: StorageDriver = { id: 'sqlite', open: SqlitePlatform.open }
