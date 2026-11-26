import { Effect, FileSystem, Path, Schema } from 'effect'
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

const ignoredDirectories = new Set(['node_modules', '.git', '.jj'])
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

/** Walks `root` without descending into ignored directories; paths are `/`-separated and relative to `root`. */
const listFiles = Effect.fn('snapshot list-files')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const walk = (relative: string): Effect.Effect<ReadonlyArray<string>, SnapshotFailed> =>
    fs.readDirectoryEntries(relative === '' ? root : path.join(root, relative)).pipe(
      Effect.mapError(error => failure(relative === '' ? root : relative, error.message)),
      Effect.flatMap(entries =>
        Effect.forEach(
          entries,
          entry => {
            const child = relative === '' ? entry.name : `${relative}/${entry.name}`
            if (entry.type === 'Directory') return ignoredDirectories.has(entry.name) ? Effect.succeed([]) : walk(child)
            return Effect.succeed(entry.type === 'File' ? [child] : [])
          },
          { concurrency: 16 },
        ),
      ),
      Effect.map(nested => nested.flat()),
    )
  return [...(yield* walk(''))].sort()
})

/** Snapshots the working copy as it is on disk: one sha256 per file, uncommitted and untracked files included. */
export const takeSnapshot = Effect.fn('snapshot take')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const hash = (content: Uint8Array) => digest.digestHex(Digest.sha256, content)
  const readWorkspaceFile = (relative: string) => fs.readFile(path.join(root, relative)).pipe(Effect.mapError(error => failure(relative, error.message)))

  const startedAt = performance.now()
  const paths = yield* listFiles(root)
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
