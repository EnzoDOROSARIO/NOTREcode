import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, FileSystem, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Deps, type Found, Pictures } from './pictures.ts'

/**
 * A server can keep its stored files in its database instead of a folder (`sqliteArtifactStore` in
 * `plugins/artifacts/src/blob-store.ts`), where no walk over the folder sees them. So the databases of a scratch folder
 * are opened, read-only, before the folder may go: one that holds a stored file keeps it, and so does one nobody can read.
 */

/** How every SQLite file starts. The settings can give the database any name, so its first bytes tell it, not its name. */
const header = 'SQLite format 3\0'

/** The usual names of a database: one with such a name and another start is damaged or of another format, which is a doubt. */
const isNamedDatabase = (file: string) => /\.(?:sqlite3?|db)$/iu.test(file)

const Counts = Schema.Tuple([Schema.Struct({ count: Schema.Int })])
const decodeCounts = Schema.decodeUnknownEffect(Counts)

const startOf = (fs: FileSystem.FileSystem, file: string) =>
  Effect.scoped(Effect.flatMap(fs.open(file), handle => handle.readAlloc(header.length))).pipe(
    Effect.map(Option.match({ onNone: () => '', onSome: bytes => new TextDecoder().decode(bytes) })),
  )

/** How many files a database stores, or null when it cannot be read: locked, damaged or of another format. */
const storedIn = (file: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [tables] = yield* Effect.flatMap(sql`SELECT count(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = 'artifact_blobs'`, decodeCounts)
    if (tables.count === 0) return 0
    // whole-table-read: this is a scratch home's own database, opened once before the home may go, and the refusal says how many files it stores.
    const [files] = yield* Effect.flatMap(sql`SELECT count(*) AS count FROM artifact_blobs`, decodeCounts)

    return files.count
  }).pipe(
    // A locked database is a doubt at once: the next look asks again, so nobody waits for the lock here.
    Effect.provide(SqlitePlatform.open({ filename: file, readonly: true, busyWait: 0 })),
    Effect.exit,
    Effect.map(Exit.getSuccess),
    Effect.map(Option.getOrNull),
  )

/** What the databases under `root` store. */
const inDatabases = Effect.fn('leftovers stored in databases')(function* (deps: Deps, root: string): Effect.fn.Return<Found> {
  const { names, doubt } = yield* Pictures.filesIn(deps, root)
  if (names === null) return Pictures.doubt(root, doubt)
  for (const name of names) {
    const file = deps.path.join(root, name)
    const start = yield* Effect.option(startOf(deps.fs, file))
    if (Option.isNone(start)) {
      if (!(yield* deps.fs.exists(file).pipe(Effect.orElseSucceed(() => true)))) continue
      return Pictures.doubt(root, `has a file that cannot be read (${name})`)
    }
    // An empty file is a database nothing was written to yet.
    if (start.value !== header && !(isNamedDatabase(name) && start.value !== '')) continue
    const count = start.value === header ? yield* storedIn(file) : null
    if (count === null) return Pictures.doubt(root, `has a database that cannot be read (${name})`)
    if (count > 0) return Pictures.stored(root, name, count)
  }

  return { count: 0, blocker: null }
})

/** All a scratch folder holds that a person may still want to look at: its files first, then what its databases store. */
export const heldIn = Effect.fn('leftovers held in folder')(function* (deps: Deps, root: string, made: ReadonlyArray<string>) {
  const files = yield* Pictures.inFolder(deps, root, made)

  return files.blocker === null ? yield* inDatabases(deps, root) : files
})
