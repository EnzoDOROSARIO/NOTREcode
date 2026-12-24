import { type Migration, transaction } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { CompositionDocument } from './format.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-compositions',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE composition_versions (
            version INTEGER PRIMARY KEY,
            document TEXT NOT NULL,
            author TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )`,
          sql`CREATE TABLE composition_proposals (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )`,
        ]),
      ),
    ),
  },
]

export const CompositionVersion = Schema.Struct({
  version: Schema.Int,
  document: CompositionDocument,
  author: Schema.String,
  message: Schema.String,
  createdAt: Schema.Number,
})
export type CompositionVersion = typeof CompositionVersion.Type

const DocumentJson = Schema.fromJsonString(CompositionDocument)
const decodeDocument = Schema.decodeUnknownEffect(DocumentJson)
const encodeDocument = Schema.encodeEffect(DocumentJson)

interface VersionRow {
  readonly version: number
  readonly document: string
  readonly author: string
  readonly message: string
  readonly created_at: number
}

const versionOf = (row: VersionRow) =>
  Effect.map(decodeDocument(row.document), (document): CompositionVersion => ({
    version: row.version,
    document,
    author: row.author,
    message: row.message,
    createdAt: row.created_at,
  }))

/** The installation's composition history: one row per version, append-only; a rollback is a new version. */
export const makeVersionStore = (sql: SqlClient.SqlClient) => {
  const latest = Effect.gen(function* () {
    // whole-table-read: the newest row in the order of its own key, one row read.
    const rows = yield* sql<VersionRow>`SELECT version, document, author, message, created_at FROM composition_versions ORDER BY version DESC LIMIT 1`

    const [row] = rows
    return row === undefined ? Option.none<CompositionVersion>() : Option.some(yield* versionOf(row))
  })
  const get = (version: number) =>
    Effect.gen(function* () {
      const rows = yield* sql<VersionRow>`SELECT version, document, author, message, created_at FROM composition_versions WHERE version = ${version}`

      const [row] = rows
      return row === undefined ? Option.none<CompositionVersion>() : Option.some(yield* versionOf(row))
    })
  const list = (limit: number) =>
    Effect.flatMap(
      // whole-table-read: the newest rows in the order of its own key, `limit` rows read.
      sql<VersionRow>`SELECT version, document, author, message, created_at FROM composition_versions ORDER BY version DESC LIMIT ${limit}`,
      rows => Effect.forEach(rows, versionOf),
    )
  const append = (entry: { readonly document: CompositionDocument; readonly author: string; readonly message: string; readonly at: number }) =>
    transaction(
      Effect.gen(function* () {
        const [top] = yield* sql<{ readonly version: number | null }>`SELECT MAX(version) AS version FROM composition_versions`
        const version = (top?.version ?? 0) + 1
        const document = yield* encodeDocument(entry.document)
        yield* sql`INSERT INTO composition_versions (version, document, author, message, created_at) VALUES (${version}, ${document}, ${entry.author}, ${entry.message}, ${entry.at})`

        return version
      }),
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql))
  /** Undoes an append whose generation was rejected, so the history only holds compositions that served. */
  const drop = (version: number) => Effect.asVoid(sql`DELETE FROM composition_versions WHERE version = ${version}`)
  return { latest, get, list, append, drop }
}

/** Proposals as JSON rows; `status` is a column so the pending list is one indexed read. */
export const makeProposalStore = <A, I>(sql: SqlClient.SqlClient, schema: Schema.Codec<A, I>) => {
  const json = Schema.fromJsonString(schema)
  const decode = Schema.decodeUnknownEffect(json)
  const encode = Schema.encodeEffect(json)
  const put = (entry: { readonly id: string; readonly status: string; readonly createdAt: number; readonly value: A }) =>
    Effect.flatMap(encode(entry.value), data =>
      Effect.asVoid(
        sql`INSERT INTO composition_proposals (id, data, status, created_at) VALUES (${entry.id}, ${data}, ${entry.status}, ${entry.createdAt})
            ON CONFLICT (id) DO UPDATE SET data = excluded.data, status = excluded.status`,
      ),
    )
  const get = (id: string) =>
    Effect.gen(function* () {
      const [row] = yield* sql<{ readonly data: string }>`SELECT data FROM composition_proposals WHERE id = ${id}`

      return row === undefined ? Option.none<A>() : Option.some(yield* decode(row.data))
    })
  const list = (status: string | undefined) =>
    Effect.flatMap(
      status === undefined
        ? sql<{ readonly data: string }>`SELECT data FROM composition_proposals ORDER BY created_at DESC LIMIT 200`
        : sql<{ readonly data: string }>`SELECT data FROM composition_proposals WHERE status = ${status} ORDER BY created_at DESC LIMIT 200`,
      rows => Effect.forEach(rows, row => decode(row.data)),
    )
  return { put, get, list }
}
