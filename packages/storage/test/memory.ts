import { SqliteClient } from '@effect/sql-sqlite-node'
import type { StorageDriver } from '@maocode/storage'

/**
 * A tiny driver written against `@maocode/storage`'s port alone, for a test that must not touch the disk: it opens an
 * in-memory database and ignores the profile's filename and its read-only flag. The shape is what a third-party driver
 * takes (`id` plus `open`); only the engine is shared, through the driver package the test itself depends on, never
 * through `@maocode/storage-sqlite`.
 */
export const memoryDriver: StorageDriver = { id: 'memory', open: () => SqliteClient.layer({ filename: ':memory:' }) }
