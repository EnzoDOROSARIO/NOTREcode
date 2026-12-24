import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { Data, Effect, Predicate } from 'effect'
import { SqlClient } from 'effect/sql'

/** What SQLite says about a statement it cannot run or plan. */
export class Refused extends Data.TaggedError('sql-plans/Refused')<{ readonly message: string }> {}

type Row = Readonly<Record<string, string | number | bigint | Uint8Array | Int8Array | ArrayBuffer | null>>

/** One SQLite with an empty database: another version can search for the same statement in another way. */
export interface Engine {
  readonly version: string
  readonly run: (sql: string) => Effect.Effect<ReadonlyArray<Row>, Refused>
}

/** The innermost message: Effect wraps what SQLite said twice. */
const reasonOf = (error: unknown): string => {
  if (Predicate.hasProperty(error, 'reason') && error.reason !== undefined) return reasonOf(error.reason)
  if (Predicate.hasProperty(error, 'cause') && error.cause !== undefined) return reasonOf(error.cause)

  return error instanceof Error ? error.message : String(error)
}

/** The SQLite inside the Node that runs this, on the caller's database. */
const ofNode = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const run: Engine['run'] = text => sql.unsafe<Row>(text).pipe(Effect.mapError(error => new Refused({ message: reasonOf(error) })))
  const [row] = yield* run('SELECT sqlite_version() AS version')

  return { version: String(row?.version), run } satisfies Engine
})

/** The SQLite of the live server's Node (24.11.1), from its published build: a test machine rarely has that Node. */
const ofLiveServer = Effect.gen(function* () {
  const sqlite = yield* Effect.promise(() => sqlite3InitModule())
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new sqlite.oo1.DB(':memory:')),
    open => Effect.sync(() => open.close()),
  )
  const run: Engine['run'] = text =>
    Effect.try({
      try: () => database.exec({ sql: text, rowMode: 'object', returnValue: 'resultRows' }),
      catch: error => new Refused({ message: reasonOf(error) }),
    })

  // Node turns foreign keys on: a delete then also searches the tables that name the deleted row.
  yield* run('PRAGMA foreign_keys = ON')

  return { version: sqlite.version.libVersion, run } satisfies Engine
})

export const engines = { ofNode, ofLiveServer }
