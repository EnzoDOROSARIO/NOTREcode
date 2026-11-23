import type { SqliteDriver, SqlValue } from './sqlite-driver.ts'

/** The slice of workerd's `SqlStorage` (`ctx.storage.sql`) the driver needs; keeps workers-types out of the Node typecheck. */
export interface DurableObjectSql {
  exec(query: string, ...bindings: Array<SqlValue>): { toArray(): Array<Record<string, unknown>> }
}

export const durableObjectSqliteDriver = (sql: DurableObjectSql): SqliteDriver => ({
  name: 'durable-object-sqlite',
  run: statement => sql.exec(statement.sql, ...statement.params).toArray(),
})
