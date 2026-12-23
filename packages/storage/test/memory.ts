import { SqliteClient } from '@effect/sql-sqlite-node'
import type { StorageDriver } from '@notrecode/storage'

/**
 * A tiny driver written against `@notrecode/storage`'s port alone, for a test that must not touch the disk: it opens an
 * in-memory database and ignores the profile's filename and its read-only flag. The shape is what a third-party driver
 * takes (`id` plus `open`); only the engine is shared, through the driver package the test itself depends on, never
 * through `@notrecode/storage/platform-sqlite`.
 */
export const memoryDriver: StorageDriver = { id: 'memory', open: () => SqliteClient.layer({ filename: ':memory:' }) }
