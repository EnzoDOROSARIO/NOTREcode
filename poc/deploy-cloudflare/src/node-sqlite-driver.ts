import type { DatabaseSync } from 'node:sqlite'
import type { SqliteDriver } from './sqlite-driver.ts'

export const nodeSqliteDriver = (database: DatabaseSync): SqliteDriver => ({
  name: 'node-sqlite',
  run: statement => database.prepare(statement.sql).all(...statement.params),
})
