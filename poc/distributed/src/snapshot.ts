import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { Effect, Schema } from 'effect'
import type { FileEntry } from './protocol.ts'

export class SnapshotError extends Schema.TaggedError<SnapshotError>()('SnapshotError', {
  path: Schema.String,
  message: Schema.String,
}) {}

export interface Snapshot {
  readonly id: string
  readonly root: string
  readonly manifest: ReadonlyArray<FileEntry>
  readonly bytes: number
  readonly hashMs: number
  /** Reads a blob back from the working copy and refuses it if the file changed since the snapshot. */
  readonly readBlob: (hash: string) => Effect.Effect<Uint8Array, SnapshotError>
}

const ignoredDirectories = new Set(['node_modules', '.git', '.jj'])

export const sha256 = (content: Uint8Array | string): string => createHash('sha256').update(content).digest('hex')

const listFiles = (root: string): Effect.Effect<ReadonlyArray<string>, SnapshotError> =>
  Effect.tryPromise({
    try: () => readdir(root, { recursive: true, withFileTypes: true }),
    catch: error => new SnapshotError({ path: root, message: String(error) }),
  }).pipe(
    Effect.map(entries =>
      entries
        .filter(entry => entry.isFile())
        .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .filter(path => !path.split('/').some(segment => ignoredDirectories.has(segment)))
        .sort(),
    ),
  )

const readWorkspaceFile = (root: string, path: string) =>
  Effect.tryPromise({ try: () => readFile(join(root, path)), catch: error => new SnapshotError({ path, message: String(error) }) })

/** Snapshots the working copy as it is on disk, so uncommitted and untracked files are included. */
export const takeSnapshot = Effect.fn('snapshot take')(function* (root: string) {
  const startedAt = performance.now()
  const paths = yield* listFiles(root)
  const manifest = yield* Effect.forEach(
    paths,
    path => Effect.map(readWorkspaceFile(root, path), content => ({ path, hash: sha256(content), size: content.byteLength })),
    { concurrency: 16 },
  )
  const pathByHash = new Map(manifest.map(entry => [entry.hash, entry.path]))
  yield* Effect.annotateCurrentSpan({ files: manifest.length })
  const snapshot: Snapshot = {
    id: sha256(JSON.stringify(manifest)).slice(0, 16),
    root,
    manifest,
    bytes: manifest.reduce((total, entry) => total + entry.size, 0),
    hashMs: performance.now() - startedAt,
    readBlob: hash =>
      Effect.gen(function* () {
        const path = pathByHash.get(hash)
        if (path === undefined) return yield* new SnapshotError({ path: hash, message: 'blob is not part of this snapshot' })
        const content = yield* readWorkspaceFile(root, path)
        if (sha256(content) !== hash) return yield* new SnapshotError({ path, message: 'file changed after the snapshot; take a new snapshot and retry' })
        return content
      }),
  }
  return snapshot
})
