import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { SqlClient } from 'effect/sql'
import { type ArchiveEntry, BackupArchive } from './backup-archive.ts'
import { ArchiveInvalid } from './backup-archive-error.ts'
import { BackupFailed, type BackupFile, type BackupInput, BackupManifest, type BackupResult, Migration, type RestorePlan, Skipped } from './backup-contracts.ts'
import { stagedDatabase } from './backup-staged.ts'

const homeFiles = ['config.json', 'plugins.lock.json', 'trust.json', 'onboarding.json']
const homeDirectories = ['plugins', 'packs', 'skills']
const dataDirectories = ['config', 'plugin-history']
const excluded = [
  'secret values: config keeps `secret:ALIAS` references and env var names only; export the variables on the restored machine',
  'ai-accounts: official CLI logins hold credentials; log in again with `mao accounts`',
  'lkg, cache, backups, processes, logs: rebuilt or machine-local',
]

const failed = (message: string, hint: string) => new BackupFailed({ message, hint })

const timestamp = (millis: number) =>
  new Date(millis)
    .toISOString()
    .replaceAll(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')

/** Every regular file under `root`, relative to it; symbolic links and `node_modules` are reported, not followed. */
const walk = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<string> = []
    const skipped: Array<typeof Skipped.Type> = []
    const visit = (relative: string): Effect.Effect<void, BackupFailed> =>
      Effect.gen(function* () {
        const absolute = relative === '' ? root : path.join(root, relative)
        const info = yield* fs.lstat(absolute)
        if (info.type === 'SymbolicLink') return skipped.push({ path: absolute, reason: 'symbolic link' })
        if (info.type === 'File') return files.push(relative)
        if (info.type !== 'Directory') return skipped.push({ path: absolute, reason: `not a regular file (${info.type})` })
        if (path.basename(absolute) === 'node_modules')
          return skipped.push({ path: absolute, reason: 'dependencies: reinstall with `mao plugins sync` after restoring' })
        const names = [...(yield* fs.readDirectory(absolute))].sort()
        yield* Effect.forEach(names, name => visit(relative === '' ? name : path.join(relative, name)), { discard: true })
      }).pipe(
        Effect.mapError(error =>
          error._tag === 'BackupFailed'
            ? error
            : failed(`could not read ${relative || root}: ${error.message}`, 'Check the permissions of the home directory, then retry.'),
        ),
      )
    if (yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false))) yield* visit('')
    return { files, skipped }
  })

const hex = (digest: Digest.Digest['Service'], bytes: Uint8Array) => digest.digestHex(Digest.sha256, bytes)

const fileOf = (entry: ArchiveEntry, sha256: string): BackupFile => ({ path: entry.path, bytes: entry.bytes.length, sha256 })

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(BackupManifest))

/**
 * Writes the archive. `VACUUM INTO` runs on the runtime's own connection, so the snapshot is consistent even while
 * runs write, and the live file is never copied byte by byte.
 */
const backup = Effect.fn('installation backup')(function* (options: {
  readonly home: string
  readonly dataDir: string
  readonly sqlite: string
  readonly input: typeof BackupInput.Type
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sql = yield* SqlClient.SqlClient
  const digest = yield* Digest.Digest
  const createdAt = yield* Clock.currentTimeMillis
  const io = (what: string) => (error: { readonly message: string }) =>
    failed(`${what}: ${error.message}`, 'Check the permissions and free space of the target directory, then retry.')
  const archive = path.resolve(options.input.out ?? path.join(options.home, 'backups', `maocode-${timestamp(createdAt)}.tar.gz`))
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-backup-' }).pipe(Effect.mapError(io('could not create a scratch directory')))
  const snapshot = path.join(scratch, 'database.sqlite')
  yield* sql.unsafe(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`).pipe(Effect.mapError(io('the database snapshot failed')))
  const migrationRows = yield* sql`SELECT plugin, id FROM _migrations ORDER BY plugin, id`.pipe(Effect.orElseSucceed(() => []))
  const migrations = yield* Schema.decodeUnknownEffect(Schema.Array(Migration))(migrationRows).pipe(Effect.orElseSucceed(() => []))
  const database = yield* fs.readFile(snapshot).pipe(Effect.mapError(io('could not read the snapshot')))

  const entries: Array<ArchiveEntry> = []
  const skipped: Array<typeof Skipped.Type> = []
  const take = (prefix: 'home' | 'data', root: string, relative: string) =>
    Effect.gen(function* () {
      const found = yield* walk(path.join(root, relative))
      skipped.push(...found.skipped)
      for (const file of found.files) {
        const bytes = yield* fs.readFile(path.join(root, relative, file)).pipe(Effect.mapError(io(`could not read ${file}`)))
        entries.push({ path: [prefix, ...relative.split(path.sep), ...file.split(path.sep)].filter(part => part !== '').join('/'), bytes })
      }
    })
  for (const file of homeFiles) {
    const absolute = path.join(options.home, file)
    if (yield* fs.exists(absolute).pipe(Effect.orElseSucceed(() => false))) yield* take('home', options.home, file)
  }
  for (const directory of [...homeDirectories, ...(options.input.artifacts === true ? ['artifacts'] : [])]) yield* take('home', options.home, directory)
  for (const directory of dataDirectories) yield* take('data', options.dataDir, directory)

  const files = yield* Effect.forEach(entries, entry => Effect.map(hex(digest, entry.bytes), sha => fileOf(entry, sha)))
  const manifest: BackupManifest = {
    format: 'maocode-backup',
    version: 1,
    createdAt,
    source: { home: options.home, dataDir: options.dataDir, sqlite: options.sqlite },
    database: { bytes: database.length, sha256: yield* hex(digest, database), migrations },
    files,
    artifacts: options.input.artifacts === true,
    skipped,
    excluded,
  }
  const bytes = yield* BackupArchive.write({
    entries: [
      { path: 'manifest.json', bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`) },
      { path: 'database.sqlite', bytes: database },
      ...entries,
    ],
    mtime: Math.floor(createdAt / 1000),
  })
  yield* fs.makeDirectory(path.dirname(archive), { recursive: true }).pipe(Effect.mapError(io('could not create the backup directory')))
  yield* fs.writeFile(`${archive}.partial`, bytes).pipe(Effect.mapError(io('could not write the archive')))
  yield* fs.rename(`${archive}.partial`, archive).pipe(Effect.mapError(io('could not write the archive')))
  yield* Effect.annotateCurrentSpan({ files: files.length, bytes: bytes.length })
  return {
    archive,
    bytes: bytes.length,
    sha256: yield* hex(digest, bytes),
    createdAt,
    files: files.length,
    database: { bytes: database.length, migrations: migrations.length },
    artifacts: manifest.artifacts,
    skipped,
    excluded,
  } satisfies BackupResult
}, Effect.scoped)

const DataLocation = Schema.Struct({ dataDir: Schema.optionalKey(Schema.String), sqlite: Schema.optionalKey(Schema.String) })

/** Where the restored config puts the data directory and the database: the runtime's own defaults (`data/maocode.sqlite`). */
const locationsOf = (options: { readonly home: string; readonly config: Uint8Array | undefined }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const parsed =
      options.config === undefined
        ? {}
        : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(DataLocation))(new TextDecoder().decode(options.config)).pipe(
            Effect.orElseSucceed(() => ({})),
          )
    const dataDir = path.resolve(options.home, parsed.dataDir ?? 'data')
    return { dataDir, sqlite: path.resolve(dataDir, parsed.sqlite ?? 'maocode.sqlite') }
  })

/** Reads and verifies an archive, and works out where each entry lands in `home`. Writes nothing. */
const plan = Effect.fn('installation restore plan')(function* (options: {
  readonly archive: string
  readonly home: string
  readonly current: { readonly home: string; readonly sqlite: string }
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const archivePath = path.resolve(options.archive)
  const raw = yield* fs
    .readFile(archivePath)
    .pipe(Effect.mapError(error => failed(`could not read ${archivePath}: ${error.message}`, 'Pass the path of a .tar.gz written by `mao backup create`.')))
  const entries = yield* BackupArchive.read(raw)
  const byPath = new Map(entries.map(entry => [entry.path, entry.bytes]))
  const manifestBytes = byPath.get('manifest.json')
  const database = byPath.get('database.sqlite')
  if (manifestBytes === undefined || database === undefined)
    return yield* new ArchiveInvalid({
      message: `${archivePath} is not a maocode backup (no manifest.json or database.sqlite)`,
      hint: 'Pass an archive `installation.backup` wrote.',
    })
  const manifest = yield* decodeManifest(new TextDecoder().decode(manifestBytes)).pipe(
    Effect.mapError(
      error =>
        new ArchiveInvalid({
          message: `the manifest is not readable: ${error.message}`,
          hint: 'The archive is from another tool or a newer maocode; restore it with the build that wrote it.',
        }),
    ),
  )
  const expected = [{ path: 'database.sqlite', sha256: manifest.database.sha256 }, ...manifest.files]
  const checked = yield* Effect.forEach(expected, file => {
    const bytes = file.path === 'database.sqlite' ? database : byPath.get(file.path)
    return bytes === undefined
      ? Effect.succeed({ path: file.path, ok: false })
      : Effect.map(hex(digest, bytes), sha => ({ path: file.path, ok: sha === file.sha256 }))
  })
  const mismatched = checked.filter(each => !each.ok).map(each => each.path)
  if (mismatched.length > 0)
    return yield* new ArchiveInvalid({
      message: `checksums do not match for ${mismatched.length} entr${mismatched.length === 1 ? 'y' : 'ies'}: ${mismatched.slice(0, 5).join(', ')}`,
      hint: 'The archive was changed or truncated after it was written; restore from another copy. Nothing was written.',
    })

  const home = path.resolve(options.home)
  const locations = yield* locationsOf({ home, config: byPath.get('home/config.json') })
  const targetOf = (file: string) => (file.startsWith('home/') ? path.join(home, file.slice(5)) : path.join(locations.dataDir, file.slice(5)))
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
  const actionOf = (target: string, bytes: Uint8Array) =>
    Effect.gen(function* () {
      if (!(yield* exists(target))) return 'add' as const
      const current = yield* fs.readFile(target).pipe(Effect.option)
      return Option.isSome(current) && (yield* hex(digest, current.value)) === (yield* hex(digest, bytes)) ? ('unchanged' as const) : ('change' as const)
    })
  const files = yield* Effect.forEach(manifest.files, file =>
    Effect.gen(function* () {
      const target = targetOf(file.path)
      return { path: target, action: yield* actionOf(target, byPath.get(file.path) ?? new Uint8Array()), bytes: byPath.get(file.path) ?? new Uint8Array() }
    }),
  )
  const fresh = !(yield* exists(path.join(home, 'config.json'))) && !(yield* exists(locations.sqlite))
  const atRestart = path.resolve(options.current.sqlite) === locations.sqlite
  return {
    archivePath,
    manifest,
    database,
    files,
    plan: {
      archive: archivePath,
      home,
      fresh,
      createdAt: manifest.createdAt,
      sourceHome: manifest.source.home,
      verified: true,
      database: {
        target: locations.sqlite,
        action: (yield* exists(locations.sqlite)) ? ('change' as const) : ('add' as const),
        migrations: manifest.database.migrations.length,
        atRestart,
      },
      files: files.map(file => ({ path: file.path, action: file.action })),
      skipped: manifest.skipped,
      excluded: manifest.excluded,
      applied: false,
      next: `Run installation.restore with confirm: true (\`mao backup restore ${archivePath}${home === path.resolve(options.current.home) ? '' : ` --home ${home}`} --yes\`) to apply it.`,
    } satisfies RestorePlan,
  }
})

const preview = (options: { readonly archive: string; readonly home: string; readonly current: { readonly home: string; readonly sqlite: string } }) =>
  Effect.map(plan(options), each => each.plan)

/** Writes each file through a sibling temporary file and a rename, so an interrupted restore never leaves a half-written file. */
const restore = Effect.fn('installation restore')(function* (options: {
  readonly archive: string
  readonly home: string
  readonly current: { readonly home: string; readonly sqlite: string }
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const planned = yield* plan(options)
  const io = (target: string) => (error: { readonly message: string }) =>
    failed(
      `could not write ${target}: ${error.message}`,
      'Check the permissions and free space of the target home, then run the restore again; it is safe to repeat.',
    )
  const put = (target: string, bytes: Uint8Array) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFile(`${target}.restoring`, bytes)
      yield* fs.rename(`${target}.restoring`, target)
    }).pipe(Effect.mapError(io(target)))
  for (const file of planned.files) if (file.action !== 'unchanged') yield* put(file.path, file.bytes)
  const target = planned.plan.database.target
  if (planned.plan.database.atRestart) yield* put(stagedDatabase(target), planned.database)
  else {
    // A WAL left by the previous database would be replayed onto the restored one.
    yield* Effect.forEach([`${target}-wal`, `${target}-shm`], file => fs.remove(file, { force: true }), { discard: true }).pipe(Effect.mapError(io(target)))
    yield* put(target, planned.database)
  }
  yield* Effect.annotateCurrentSpan({ files: planned.files.length, atRestart: planned.plan.database.atRestart })
  return {
    ...planned.plan,
    applied: true,
    next: planned.plan.database.atRestart
      ? 'Restart maocode (stop `mao serve` and the web server first): the restored database is swapped in at the next start.'
      : `Restored. Use it with MAOCODE_HOME=${planned.plan.home} mao status; export the secret variables the config references, then run \`mao plugins sync\` if plugins had dependencies.`,
  } satisfies RestorePlan
})

export class InstallationBackup {
  static readonly backup = backup
  static readonly preview = preview
  static readonly restore = restore
}
