import { Schema } from 'effect'
import { FederationStorageFailure } from './contracts.ts'

/** A failed query becomes a typed, actionable error: the caller knows which file to check and what to retry. */
export const storageFailure = (cause: { readonly message: string }) =>
  new FederationStorageFailure({
    message: `federation storage failed: ${cause.message}`,
    hint: 'check that the database file is writable and not held by another process, then retry',
  })

/** A row that no longer matches its schema means the file was written by another version; guessing would corrupt state. */
export const rowFailure = (error: Schema.SchemaError) =>
  new FederationStorageFailure({
    message: `a federation row has an unexpected shape: ${error.message}`,
    hint: 'the database was written by another version of this plugin; restart on the matching version or restore a backup',
  })
