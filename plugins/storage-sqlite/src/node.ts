import { SqlitePlatform } from '@maocode/storage/platform-sqlite'

/** SQLite on Node (`node:sqlite` underneath), opened by the library that also selects the driver, so both agree on it. */
export const node = SqlitePlatform.node
