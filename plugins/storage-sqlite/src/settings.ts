import { Schema } from 'effect'

/**
 * How a commit reaches the disk. `normal` (default): the WAL is synced at checkpoints, so an app crash loses nothing and
 * an OS crash or power loss can drop the last few writes. `full`: every commit syncs the WAL first.
 */
export const SqliteSynchronous = Schema.Literals(['normal', 'full']).annotate({
  description:
    'normal (default): an app crash loses nothing, an OS crash or power loss can drop the last few writes. full: syncs every commit, slower on every write.',
})
export type SqliteSynchronous = typeof SqliteSynchronous.Type

/** The `storage` section of the installation config. */
export const StorageSettings = Schema.Struct({
  sqlite: Schema.optionalKey(Schema.Struct({ synchronous: Schema.optionalKey(SqliteSynchronous) })),
})
export type StorageSettings = typeof StorageSettings.Type
