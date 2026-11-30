import { SqlitePlatform } from '@maocode/storage/platform-sqlite'

/** SQLite on Bun (`bun:sqlite`), opened by the library that also selects the driver, so both agree on it. */
export const bun = SqlitePlatform.bun
