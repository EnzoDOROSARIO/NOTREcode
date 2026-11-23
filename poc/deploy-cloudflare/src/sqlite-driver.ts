/**
 * The only thing that differs between profiles: a synchronous SQLite statement runner.
 * Durable Object `ctx.storage.sql` and `node:sqlite` are both synchronous, so the port stays tiny.
 */
export type SqlValue = string | number | null

export interface SqliteDriver {
  readonly name: string
  readonly run: (statement: { readonly sql: string; readonly params: ReadonlyArray<SqlValue> }) => ReadonlyArray<Readonly<Record<string, unknown>>>
}
