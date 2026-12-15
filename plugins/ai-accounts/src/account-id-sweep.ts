import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * Every reference to an account id follows the one-time rename `010-ai-accounts-slugs` recorded (the ids used to be the
 * DSH route they came from, `claude_work_<hash>`, and are the default `<provider>-<label>` now). A rename is only half
 * done when the accounts table moved: threads, runs, budgets, usage and the person's own config and profile files name
 * an account by id too, and an id nothing answers is a route that silently stops paying.
 *
 * The migration owns the accounts tables and the two bare id columns. This pass rewrites every other text column's JSON
 * strings (`"<old id>"`), and the files that carry config: the installation's `config.json` and `profiles/*.json`, the
 * project's `.notrecode` config and profiles, and the keeper records a resumed CLI turn reads. It runs once at boot,
 * consumes the mapping, and leaves nothing behind.
 */

/** One rename the migration recorded: the id an account had, and the id it has now. */
export interface AccountRename {
  readonly oldId: string
  readonly newId: string
}

/** A name this pass may interpolate into SQL: anything else in `sqlite_master` is skipped, never executed. */
const identifier = Schema.String.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/))

const named = (value: string) => Option.isSome(Schema.decodeUnknownOption(identifier)(value))

/** The renames the migration left to apply, `[]` when there is nothing to do (the common boot). */
const pending = (sql: SqlClient.SqlClient) =>
  sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ai_account_ids'`.pipe(
    Effect.flatMap(found =>
      found.length === 0
        ? Effect.succeed([] satisfies ReadonlyArray<AccountRename>)
        : sql<{ readonly old_id: string; readonly new_id: string }>`SELECT old_id, new_id FROM ai_account_ids`.pipe(
            Effect.map(rows => rows.map(row => ({ oldId: row.old_id, newId: row.new_id }))),
          ),
    ),
  )

/** `"<id>"` in a column and `<id>` as the whole column: the two shapes an account id takes (a JSON string, a value). */
const quoted = (renames: ReadonlyArray<AccountRename>) => renames.map(rename => ({ find: JSON.stringify(rename.oldId), replace: JSON.stringify(rename.newId) }))
const bare = (renames: ReadonlyArray<AccountRename>) => renames.map(rename => ({ find: rename.oldId, replace: rename.newId }))

/**
 * Rewrites the old ids a column holds, in one statement per shape: nested `replace()` settles every id at once, and the
 * WHERE keeps an untouched table out of the write path.
 */
const rewriteColumn = Effect.fn('ai accounts rewrite account column')(function* (
  sql: SqlClient.SqlClient,
  table: string,
  column: string,
  renames: ReadonlyArray<AccountRename>,
) {
  const shapes = [
    { edits: quoted(renames), guard: 'LIKE', pattern: (find: string) => `%${find}%` },
    { edits: bare(renames), guard: '=', pattern: (find: string) => find },
  ] as const
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- two shapes, each one statement
  for (const shape of shapes) {
    const expression = shape.edits.reduce((text, _edit) => `replace(${text}, ?, ?)`, `"${column}"`)
    const params = shape.edits.flatMap(edit => [edit.find, edit.replace])
    const touched = shape.edits.map(() => `"${column}" ${shape.guard} ?`).join(' OR ')
    const guards = shape.edits.map(edit => shape.pattern(edit.find))
    yield* sql.unsafe(`UPDATE "${table}" SET "${column}" = ${expression} WHERE ${touched}`, [...params, ...guards]).pipe(Effect.asVoid)
  }
})

const textColumns = (sql: SqlClient.SqlClient, table: string) =>
  sql
    .unsafe<{ readonly name: string; readonly type: string }>(`SELECT name, type FROM pragma_table_info('${table}')`)
    .pipe(Effect.map(columns => columns.filter(column => column.type.toUpperCase() === 'TEXT' && named(column.name))))

/** Every table's text columns, except the accounts tables the migration already settled (and SQLite's own). */
const rewriteTables = Effect.fn('ai accounts rewrite account references')(function* (sql: SqlClient.SqlClient, renames: ReadonlyArray<AccountRename>) {
  const tables = yield* sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
  for (const { name } of tables) {
    if (name.startsWith('ai_accounts') || name === 'ai_account_ids' || name === '_migrations' || !named(name)) continue
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one statement per column, and the loop is the batch
    for (const column of yield* textColumns(sql, name)) yield* rewriteColumn(sql, name, column.name, renames)
  }
})

/** The places a config keeps account references in: a file, or a directory whose `*.json` entries are ones. */
const configPlaces = (options: { readonly home: string | null; readonly project: string | null; readonly path: Path.Path }) => {
  const places: Array<string> = []
  if (options.home !== null)
    places.push(
      options.path.join(options.home, 'config.json'),
      options.path.join(options.home, 'onboarding.json'),
      options.path.join(options.home, 'profiles'),
      options.path.join(options.home, 'agent-runtimes', 'keepers'),
    )
  if (options.project !== null)
    places.push(options.path.join(options.project, '.notrecode', 'config.json'), options.path.join(options.project, '.notrecode', 'profiles'))
  return places
}

/** The JSON files a place holds: its own file, or the `*.json` entries of a directory it names (nothing when missing). */
const jsonFilesIn = Effect.fn('ai accounts config files')(function* (options: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly target: string
}) {
  const isDirectory = yield* options.fs.stat(options.target).pipe(
    Effect.map(info => info.type === 'Directory'),
    Effect.orElseSucceed(() => false),
  )
  if (!isDirectory) return (yield* options.fs.exists(options.target).pipe(Effect.orElseSucceed(() => false))) ? [options.target] : []
  const names = yield* options.fs.readDirectory(options.target).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

  return names.filter(name => name.endsWith('.json')).map(name => options.path.join(options.target, name))
})

/** Rewrites `"<old id>"` in a file's text; a file without an old id is never written, so a boot touches nothing. */
const rewriteFile = Effect.fn('ai accounts rewrite account file')(function* (options: {
  readonly fs: FileSystem.FileSystem
  readonly file: string
  readonly renames: ReadonlyArray<AccountRename>
}) {
  const text = yield* options.fs.readFileString(options.file).pipe(Effect.option)
  if (Option.isNone(text)) return false
  const next = options.renames.reduce((current, rename) => current.replaceAll(JSON.stringify(rename.oldId), JSON.stringify(rename.newId)), text.value)
  if (next === text.value) return false
  yield* options.fs.writeFileString(options.file, next)

  return true
})

export interface AccountReferenceOptions {
  /** The installation home (`config.json`, `profiles/`, keeper records); null leaves the files alone. */
  readonly home: string | null
  /** The project whose `.notrecode` config carries agent routes; null leaves them alone. */
  readonly project: string | null
}

/**
 * Applies the recorded renames to every stored reference and to the config files, then clears the mapping. Returns how
 * many files were rewritten. A boot with no mapping reads one table name and returns.
 *
 * The config files are rewritten while this process already holds its loaded copy, so a route that names an old id can
 * fall back for the boot that applies the rename; the next boot reads the file this pass wrote.
 */
export const rewriteAccountIdReferences = Effect.fn('ai accounts rewrite account id references')(function* (options: AccountReferenceOptions) {
  const sql = yield* SqlClient.SqlClient
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const renames = yield* pending(sql)
  if (renames.length === 0) return { files: 0 }
  yield* rewriteTables(sql, renames)
  let files = 0
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- files are written one at a time, so a failure names the one that stopped
  for (const place of configPlaces({ ...options, path }))
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- a file is rewritten in place, one at a time
    for (const file of yield* jsonFilesIn({ fs, path, target: place })) if (yield* rewriteFile({ fs, file, renames })) files += 1
  yield* sql`DELETE FROM ai_account_ids`
  yield* Effect.annotateCurrentSpan({ renames: renames.length, files })

  return { files }
})
