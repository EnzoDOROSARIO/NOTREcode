import { SqlitePlatform } from '@maocode/storage/platform-sqlite'

/**
 * The plugin's driver selection is the library's (`@maocode/storage/platform-sqlite`): the last-known-good fallback opens
 * a database through the same module before any plugin loads, so the one switch lives where both may name it.
 */
export const platformSqlite = SqlitePlatform.open
