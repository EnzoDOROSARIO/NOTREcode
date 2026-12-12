import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host/host'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Console, Effect, FileSystem, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

class MigrationFailed extends Schema.TaggedError<MigrationFailed>()('MigrationFailed', { message: Schema.String, hint: Schema.String }) {}
const refused = (message: string) => new MigrationFailed({ message, hint: 'Check the original home and retry the command.' })

/** The entry's synchronous lstat, passed in so this lazy chunk shares no module with the entry chunk. */
type BootEntry = (path: string) => 'missing' | 'directory' | 'file' | 'link' | 'special'

interface Homes {
  readonly old: string
  readonly next: string
}
const pathColumns = new Set([
  'ai_accounts.profile_dir',
  'best_of_batches.project',
  'best_of_candidates.workspace',
  'budget_spend.project',
  'chat_channels.project',
  'chat_links.project',
  'checkpoints.project',
  'checkpoints.workspace_path',
  'checkpoint_files.path',
  'integration_entries.project',
  'members_memberships.project',
  'members_projects.project',
  'members_invitations.project',
  'memory_notes.project',
  'processes.cwd',
  'processes.log_path',
  'references_saved.path',
  'viewed_files.path',
  'sessions_index.path',
  'sessions_index.cwd',
  'teams.project',
  'projects.path',
  'threads.project',
  'read_receipts.path',
  'triggers.file',
  'watchtower_runs.report_path',
  'whiteboard_boards.project',
  'jj_workspaces.project',
  'jj_workspaces.path',
  'jj_workspace_recipes.project',
  'jj_workspace_repos.project',
  'jj_workspace_repos.path',
  'jj_start_defaults.project',
  'jj_auto_land.project',
  'workstream_thread_links.path',
  // The provider CLIs keep their own stores inside the account profiles under the home: Codex's state database and
  // OpenCode's project table name files and worktrees there.
  'threads.rollout_path',
  'project.worktree',
])

const migrateStore = Effect.fn('installation migrate store')(
  function* (options: Homes & { readonly filename: string }) {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const prefix = `${options.old}/`
        const columns = yield* sql<{
          tableName: string
          columnName: string
        }>`SELECT m.name AS tableName, p.name AS columnName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table' AND m.name NOT GLOB 'sqlite_*'`
        const updates = []
        const unknown = []
        for (const row of columns) {
          const table = sql(row.tableName)
          const column = sql(row.columnName)
          const matches = sql`typeof(${column})='text' AND substr(${column},1,length(${prefix}))=${prefix}`
          const counts = yield* sql<{ n: number }>`SELECT count(*) AS n FROM ${table} WHERE ${matches}`
          const count = counts[0]?.n ?? 0
          if (count === 0) continue
          const key = `${row.tableName}.${row.columnName}`
          yield* Console.error(`Home migration: ${key}: ${count}`)
          if (!pathColumns.has(key)) {
            unknown.push(key)
            continue
          }
          updates.push(sql`UPDATE ${table} SET ${column}=${options.next} || substr(${column},length(${prefix})) WHERE ${matches}`)
        }
        if (unknown.length > 0) return yield* Effect.fail(refused(`Unknown home paths in ${unknown.join(', ')}. Review those columns before retrying.`))
        yield* sql`PRAGMA defer_foreign_keys=ON`
        for (const update of updates) yield* update
      }),
    )
  },
  (effect, options) => effect.pipe(Effect.provide(SqlitePlatform.open({ filename: options.filename }))),
)

const verify = Effect.fn('installation verify copy')(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem
  const source = yield* fs.open(from)
  const copy = yield* fs.open(to)
  while (true) {
    const a = yield* source.readAlloc(1024 * 1024)
    const b = yield* copy.readAlloc(1024 * 1024)
    if (Option.isNone(a) && Option.isNone(b)) return
    if (Option.isNone(a) || Option.isNone(b) || a.value.length !== b.value.length || !a.value.every((byte, i) => byte === b.value[i]))
      return yield* Effect.fail(refused('Home copy verification failed. Check free space and retry.'))
  }
}, Effect.scoped)

const DirectorySettings = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
const document = Effect.fn('installation migrate document')(function* (options: Homes & { readonly file: string }) {
  const fs = yield* FileSystem.FileSystem
  const raw = yield* fs.readFileString(options.file)
  const decoded = yield* Schema.decodeUnknownEffect(DirectorySettings)(raw).pipe(
    Effect.mapError(() => refused('Check config.json and profiles for invalid JSON before retrying.')),
  )
  const relocate = (value: string) => (value === options.old || value.startsWith(`${options.old}/`) ? options.next + value.slice(options.old.length) : value)
  const rewrite = (value: Schema.Json, field: string): Schema.Json => {
    if (typeof value === 'string') {
      if (field === 'format' && value === 'maocode.profile') return 'notrecode.profile'
      if (field === 'sqlite') return relocate(value).replace(/(^|\/)maocode\.sqlite$/u, '$1notrecode.sqlite')
      if (['dataDir', 'directories', 'directory', 'profileDir'].includes(field)) return relocate(value)
      return value
    }
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(item => rewrite(item, field))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item, key)]))
  }
  const next = rewrite(decoded, '')
  if (JSON.stringify(next) !== JSON.stringify(decoded)) yield* fs.writeFileString(options.file, `${JSON.stringify(next, null, 2)}\n`)
})

const lock = Schema.fromJsonString(Schema.Union([Schema.Int, Schema.Struct({ pid: Schema.Int })]))
const checkOwner = Effect.fn('installation check home owner')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  const held = yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(lock)), Effect.option)
  if (Option.isNone(held))
    return yield* Effect.fail(
      new MigrationFailed({
        message: `${file} names no pid, so the installation may still be in use.`,
        hint: 'Stop every `mao serve`, supervisor and lander on this home, delete that file, then run notre again.',
      }),
    )
  const pid = typeof held.value === 'number' ? held.value : held.value.pid
  if (yield* host.isAlive(pid))
    return yield* Effect.fail(
      new MigrationFailed({
        message: `The installation is in use: pid ${pid} holds ${file}.`,
        hint: `Stop it with \`kill ${pid}\` (a shared server: \`mao server stop\`), then run notre again.`,
      }),
    )
})

/** Work only on a verified private copy. The original, including database sidecars, becomes the permanent backup. */
export const migrate = Effect.fn('installation migrate home')(
  function* (options: { readonly user: string; readonly bootEntry: BootEntry }) {
    const user = options.user
    const bootEntry = options.bootEntry
    const fs = yield* FileSystem.FileSystem
    const old = `${user}/.maocode`
    const next = `${user}/.notrecode`
    const guard = `${user}/.notrecode-migrating`
    if (bootEntry(next) !== 'missing') return
    if (bootEntry(guard) !== 'missing')
      return yield* Effect.fail(refused(`Migration in progress or interrupted. Inspect ${guard} and the backup before retrying.`))
    if (bootEntry(old) === 'missing') return
    if (bootEntry(old) !== 'directory') return yield* Effect.fail(refused(`Move the original directory to ${old} without a symlink and retry.`))
    yield* Effect.acquireRelease(fs.writeFileString(guard, old, { flag: 'wx', mode: 0o600 }), () => fs.remove(guard).pipe(Effect.orDie))
    const privateDir = yield* fs.makeTempDirectoryScoped({ directory: user, prefix: '.notrecode-copy-' })
    const stage = `${privateDir}/home`
    const backup = `${old}.backup-${privateDir.slice(privateDir.lastIndexOf('-') + 1)}`
    const files: string[] = []
    const directories = ['']
    for (const dir of directories) {
      yield* fs.makeDirectory(stage + dir, { mode: 0o700 })
      for (const name of yield* fs.readDirectory(old + dir)) {
        const relative = `${dir}/${name}`
        const source = old + relative
        const target = stage + relative
        const kind = bootEntry(source)
        if (kind === 'directory') {
          directories.push(relative)
          continue
        }
        if (kind === 'link' && !/\.(?:db|sqlite3?)(?:-wal|-shm|-journal)?$|\.lock$|\.pid$/u.test(name)) {
          const link = yield* fs.readLink(source)
          yield* fs.symlink(link, target)
          continue
        }
        if (kind !== 'file') return yield* Effect.fail(refused(`Stop old services and check unsupported entry ${relative} before retrying.`))
        if (/^(?:serve|server|start|supervisor|land|lander)\.(?:lock|pid)$/u.test(name)) yield* checkOwner(source)
        files.push(relative)
        yield* fs.copyFile(source, target)
        yield* fs.chmod(target, (yield* fs.stat(source)).mode & 0o777)
      }
    }
    for (const file of files) yield* verify(old + file, stage + file)
    for (const file of files) {
      if (file === '/config.json' || /^\/profiles\/[^/]+\.json$/u.test(file)) yield* document({ old, next, file: stage + file })
      if (/\.(?:sqlite3?|db)$/u.test(file)) yield* migrateStore({ old, next, filename: stage + file })
    }
    for (const file of files) {
      if (!file.endsWith('/maocode.sqlite') && !/\/maocode\.sqlite-(?:wal|shm|journal)$/u.test(file)) continue
      const destination = stage + file.replace(/\/maocode\.sqlite(?=-|$)/u, '/notrecode.sqlite')
      if (bootEntry(stage + file) === 'missing') continue
      if (bootEntry(destination) !== 'missing') return yield* Effect.fail(refused('Both database names exist. Choose the active database before retrying.'))
      yield* fs.rename(stage + file, destination)
    }
    if (bootEntry(next) !== 'missing' || bootEntry(backup) !== 'missing')
      return yield* Effect.fail(refused('Destination appeared during migration. Inspect both homes before retrying.'))
    yield* Effect.uninterruptible(
      fs.rename(old, backup).pipe(Effect.andThen(fs.rename(stage, next).pipe(Effect.onError(() => fs.rename(backup, old).pipe(Effect.orDie))))),
    )
    yield* Console.error(`Home moved to ${next}. Original kept at ${backup}.`)
  },
  Effect.scoped,
  Effect.provide(layerNode),
  Effect.provide(NodeServices.layer),
)

const report = (error: MigrationFailed) => Console.error(`${error.message}\nhint: ${error.hint}`).pipe(Effect.as(false))

/** Resolves `true` when the boot may go on: moved, or nothing to move. */
export const migrateHome = (options: { readonly user: string; readonly interactive: boolean; readonly bootEntry: BootEntry }) =>
  Effect.runPromise(
    (options.interactive
      ? migrate(options).pipe(Effect.as(true))
      : Effect.fail(
          new MigrationFailed({
            message: `Your installation is still at ${options.user}/.maocode.`,
            hint: 'Run `notre` once in a terminal to move it to ~/.notrecode, or set NOTRECODE_HOME.',
          }),
        )
    ).pipe(Effect.catchTag('MigrationFailed', report)),
  )
