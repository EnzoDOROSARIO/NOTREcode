import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import type { FileEntry } from './protocol.ts'

export class SnapshotFailed extends Schema.TaggedError<SnapshotFailed>()('SnapshotFailed', {
  path: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A content-addressed view of a workspace directory, taken from disk so uncommitted and untracked files are included. */
export interface Snapshot {
  readonly id: string
  readonly root: string
  readonly manifest: ReadonlyArray<FileEntry>
  readonly bytes: number
  readonly hashMs: number
  /** Reads a blob back from the working copy and refuses it if the file changed since the snapshot. */
  readonly readBlob: (hash: string) => Effect.Effect<Uint8Array, SnapshotFailed>
}

/** How a snapshot decides what not to carry; the installation home is refused, every sensitive name is skipped. */
export interface SnapshotOptions {
  /**
   * The installation home a snapshot must never carry: `MAOCODE_HOME`, else `$HOME/.maocode`. Defaults to the current
   * process's home; a test passes the home it built.
   */
  readonly maocodeHome?: string | undefined
  /** A VCS inventory can narrow the regular files sent; it cannot override the home guard or deny-list. */
  readonly files?: ReadonlyArray<string> | undefined
}

const ignoredDirectories = new Set(['node_modules'])
/** VCS internals, as directories and as the `.git` file a worktree has. */
const vcsNames = new Set(['.git', '.jj', '.hg', '.svn'])
/** Credential stores that live in directories of their own. */
const credentialDirectories = new Set(['.ssh', '.aws'])
/** Files whose whole name marks them as keys, tokens or logins. */
const credentialNames = new Set([
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
])
const credentialExtensions = /\.(pem|key|p12|pfx|jks|keystore|der|crt)$/i
const sqliteDatabase = /\.(sqlite|sqlite3|db|db3)(-(wal|shm|journal))?$/i
const envFile = /^\.env/i

/**
 * Names no snapshot carries: SQLite databases (the installation's identity keys live in one), `.env*`, private keys and
 * credential files, and VCS internals. A project that needs one of these on the worker must ship it as an explicit input.
 */
export const deniedFile = (name: string) =>
  vcsNames.has(name) || credentialNames.has(name) || credentialExtensions.test(name) || sqliteDatabase.test(name) || envFile.test(name)

/** A directory a snapshot never descends into; the same names a run's changes are read back without. */
export const deniedDirectory = (name: string) => ignoredDirectories.has(name) || vcsNames.has(name) || credentialDirectories.has(name)

const textEncoder = new TextEncoder()

const failure = (path: string, message: string) =>
  new SnapshotFailed({
    path,
    message,
    hint: 'Check that the workspace root exists and is readable, then retry; a file that changes mid-snapshot is refused rather than sent stale.',
  })

/**
 * A run that names no workspace ships nothing rather than the coordinator's cwd, which may hold the installation's data.
 * The worker still materializes an empty run directory (a valid snapshot), so a command can run there with no project.
 */
export const emptySnapshot: Snapshot = {
  id: 'empty',
  root: '',
  manifest: [],
  bytes: 0,
  hashMs: 0,
  readBlob: contentHash => Effect.fail(failure(contentHash, 'an empty snapshot has no blobs to read')),
}

const homeVariable = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Effect.mapError(
      error =>
        new SnapshotFailed({
          path: name,
          message: `${name} could not be read: ${error.message}`,
          hint: 'Check the environment the coordinator runs in (MAOCODE_HOME, HOME), then retry: a snapshot never carries an installation home.',
        }),
    ),
  )

/** The installation home this process belongs to (`MAOCODE_HOME`, else `$HOME/.maocode`), when it is knowable. */
const maocodeHomeOf = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = yield* homeVariable('MAOCODE_HOME')
  if (Option.isSome(explicit)) return path.resolve(explicit.value)
  const userHome = yield* homeVariable('HOME')
  return Option.isSome(userHome) ? path.join(path.resolve(userHome.value), '.maocode') : undefined
})

/** True when `target` is `base` or a descendant of it. */
const related = (path: Path.Path, base: string, target: string) => {
  const relative = path.relative(base, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/**
 * Refuses a snapshot whose root is the installation home, sits inside it, or contains it. It fails closed: the guard
 * would rather stop a run than copy `data/maocode.sqlite` to another machine (the 2026-11-26 Linux trial did exactly
 * that). A root outside the home is normal; both sides are compared on their real path so a symlink cannot slip past.
 */
const refuseSharedHome = Effect.fn('snapshot home guard')(function* (root: string, options: SnapshotOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const configured = options.maocodeHome ?? (yield* maocodeHomeOf)
  if (configured === undefined) return
  const resolved = (target: string) => fs.realPath(target).pipe(Effect.option, Effect.map(Option.getOrElse(() => path.resolve(target))))
  const home = yield* resolved(configured)
  const candidate = yield* resolved(root)
  if (!related(path, candidate, home) && !related(path, home, candidate)) return
  return yield* new SnapshotFailed({
    path: root,
    message: `the snapshot root ${root} overlaps the maocode home ${home}`,
    hint: 'Fleet snapshots never include the installation home. Pass a project directory as `workspace`, or run the command with `placement: "local"`.',
  })
})

/** Walks `root` without descending into ignored directories; paths are `/`-separated and relative to `root`. */
const listFiles = Effect.fn('snapshot list-files')(function* (root: string, inventory: ReadonlyArray<string> | undefined) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = inventory === undefined ? undefined : new Set(inventory)
  const directories = new Set<string>()
  for (const file of files ?? []) {
    for (let cut = file.lastIndexOf('/'); cut > 0; cut = file.lastIndexOf('/', cut - 1)) directories.add(file.slice(0, cut))
  }
  const walk = (relative: string): Effect.Effect<ReadonlyArray<string>, SnapshotFailed> =>
    fs.readDirectoryEntries(relative === '' ? root : path.join(root, relative)).pipe(
      Effect.mapError(error => failure(relative === '' ? root : relative, error.message)),
      Effect.flatMap(entries =>
        Effect.forEach(
          entries,
          entry => {
            const child = relative === '' ? entry.name : `${relative}/${entry.name}`
            if (entry.type === 'Directory') {
              return deniedDirectory(entry.name) || (files !== undefined && !directories.has(child)) ? Effect.succeed([]) : walk(child)
            }
            return Effect.succeed(entry.type === 'File' && !deniedFile(entry.name) && (files === undefined || files.has(child)) ? [child] : [])
          },
          { concurrency: 16 },
        ),
      ),
      Effect.map(nested => nested.flat()),
    )
  return [...(yield* walk(''))].sort()
})

/** Snapshots the working copy as it is on disk: one sha256 per file, uncommitted and untracked files included. */
export const takeSnapshot = Effect.fn('snapshot take')(function* (root: string, options: SnapshotOptions = {}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const hash = (content: Uint8Array) => digest.digestHex(Digest.sha256, content)
  const readWorkspaceFile = (relative: string) => fs.readFile(path.join(root, relative)).pipe(Effect.mapError(error => failure(relative, error.message)))

  yield* refuseSharedHome(root, options)
  const startedAt = performance.now()
  const paths = yield* listFiles(root, options.files)
  const manifest = yield* Effect.forEach(
    paths,
    relative =>
      Effect.flatMap(readWorkspaceFile(relative), content =>
        Effect.map(hash(content), contentHash => ({ path: relative, hash: contentHash, size: content.byteLength })),
      ),
    { concurrency: 16 },
  )
  const pathByHash = new Map(manifest.map(entry => [entry.hash, entry.path]))
  yield* Effect.annotateCurrentSpan({ files: manifest.length })
  const snapshot: Snapshot = {
    id: (yield* hash(textEncoder.encode(JSON.stringify(manifest)))).slice(0, 16),
    root,
    manifest,
    bytes: manifest.reduce((total, entry) => total + entry.size, 0),
    hashMs: performance.now() - startedAt,
    readBlob: contentHash =>
      Effect.gen(function* () {
        const relative = pathByHash.get(contentHash)
        if (relative === undefined) return yield* failure(contentHash, 'blob is not part of this snapshot')
        const content = yield* readWorkspaceFile(relative)
        if ((yield* hash(content)) !== contentHash) return yield* failure(relative, 'file changed after the snapshot; take a new snapshot and retry')
        return content
      }),
  }
  return snapshot
})
