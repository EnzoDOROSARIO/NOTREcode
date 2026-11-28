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

/** The `storage` section of the installation config: which driver opens the database, and that driver's own options. */
export const StorageSettings = Schema.Struct({
  /**
   * The driver that opens the database (`sqlite` when unset), from the ones the running profile loaded. An installation
   * setting: it is read once at boot, and a driver a profile does not load is rejected with the ids it does.
   */
  driver: Schema.optionalKey(Schema.NonEmptyString),
  sqlite: Schema.optionalKey(Schema.Struct({ synchronous: Schema.optionalKey(SqliteSynchronous) })),
})
export type StorageSettings = typeof StorageSettings.Type
