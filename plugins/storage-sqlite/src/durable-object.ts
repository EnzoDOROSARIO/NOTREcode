import type { DurableObjectStorage } from '@cloudflare/workers-types'
import * as SqliteClient from '@effect/sql-sqlite-do/SqliteClient'

/**
 * SQLite in a Cloudflare Durable Object. Passing the whole storage (not only `storage.sql`) lets the client run
 * transactions through the Durable Object's own transaction API; a DO is single-threaded, so no busy timeout.
 */
export const durableObject = (storage: DurableObjectStorage) => SqliteClient.layer({ storage })
