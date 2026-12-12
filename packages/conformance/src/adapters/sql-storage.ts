import type { SqlClient } from 'effect/sql'
import { sqlStorageCases } from '@notrecode/storage/testing'
import { type AdapterImplementation, runAdapterSuite } from './run.ts'

/**
 * Runs the storage suite on each driver layer's client (Node file, Node memory, Bun, Durable Object, a third party's).
 * The cases belong to the contract (`@notrecode/storage/testing`); this only runs them through the adapter report.
 */
export const sqlStorageConformance = <R>(options: { readonly implementations: ReadonlyArray<AdapterImplementation<SqlClient.SqlClient, R>> }) =>
  runAdapterSuite({ suite: 'sql storage', cases: sqlStorageCases, implementations: options.implementations })
