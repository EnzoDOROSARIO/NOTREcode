import { temporaryDatabase } from '@notrecode/kernel-test/database'

/** A fresh SQLite file per test, so no test sees another's entries; scoped to the test that asked. */
export const database = temporaryDatabase('cache.db')
