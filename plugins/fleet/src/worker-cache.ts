import { Effect, FileSystem, Option, Path } from 'effect'
import { KeptPictures } from './kept-pictures.ts'

export interface WorkerCacheLimits {
  /** Bytes of content-addressed blobs kept; the least recently written go first. Default 2 GiB. */
  readonly maxBytes: number
  /** Materialized snapshot directories kept; the oldest go first. Default 20. */
  readonly maxRuns: number
}

export const defaultWorkerCacheLimits: WorkerCacheLimits = { maxBytes: 2 * 1024 ** 3, maxRuns: 20 }

/** How often a joined worker bounds its cache again; `0` prunes at start only. Ten minutes: long enough to cost nothing, short enough that a daemon running for days never drifts far past its bounds. */
export const defaultWorkerCacheGcIntervalMs = 600_000

/** One snapshot directory a pass kept: its snapshot id and when it was last written. */
interface KeptRun {
  readonly snapshotId: string
  readonly mtimeMs: number
}

interface Stored {
  readonly name: string
  readonly size: number
  readonly mtime: number
}

const listStored = Effect.fn('stored list')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = yield* fs.readDirectory(directory)
  return yield* Effect.forEach(
    names.filter(name => !name.startsWith('.')),
    name =>
      Effect.map(fs.stat(path.join(directory, name)), (info): Stored => ({
        name,
        size: Number(info.size),
        mtime: Option.getOrElse(
          Option.map(info.mtime, date => date.getTime()),
          () => 0,
        ),
      })),
    { concurrency: 16 },
  )
})

/**
 * Bounds a worker's cache: removes the oldest snapshot directories past `maxRuns` that no caller keeps, then, newest
 * first, keeps each blob that still fits in `maxBytes` and removes the rest. Materialized files are copies, so a removed
 * blob never breaks a kept snapshot. The pictures a run made leave its directory before it goes, and a directory that
 * cannot be read to its end stays. It runs at worker start and again on every gc tick, and reports the blob hashes it
 * removed — so the worker forgets them and the coordinator stops counting them — and the snapshot directories it left.
 */
export const pruneWorkerCache = Effect.fn('fleet worker cache prune')(function* (options: {
  readonly blobDirectory: string
  readonly runDirectory: string
  readonly limits: WorkerCacheLimits
  /** Snapshot ids this pass must not remove: a run in it has not ended. Never removed, whatever their age. */
  readonly keep?: ReadonlySet<string> | undefined
  /**
   * Whether this pass may remove blobs. A cache shared across workers (`blobCacheDirectory`) is caller-owned: another
   * worker may be materializing from any of its blobs right now, so the workers keep only their own run directories.
   */
  readonly pruneBlobs?: boolean | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(options.runDirectory, { recursive: true })
  const keep = options.keep ?? new Set<string>()
  const runs = (yield* listStored(options.runDirectory)).toSorted((left, right) => right.mtime - left.mtime)
  const staleRuns = runs.slice(options.limits.maxRuns).filter(run => !keep.has(run.name))
  const home = path.dirname(options.runDirectory)
  const removedRuns = yield* Effect.filter(staleRuns, run => {
    const target = path.join(options.runDirectory, run.name)

    return KeptPictures.rescue({ home, target, blobDirectory: options.blobDirectory }).pipe(
      Effect.andThen(fs.remove(target, { recursive: true })),
      Effect.as(true),
      Effect.catch(error => Effect.as(Effect.logDebug(`run directory ${run.name} stays: ${error.message}`), false)),
    )
  })

  const blobs: ReadonlyArray<Stored> = options.pruneBlobs === false ? [] : yield* listStored(options.blobDirectory)
  const orderedBlobs = blobs.toSorted((left, right) => right.mtime - left.mtime || left.name.localeCompare(right.name))
  let kept = 0
  const staleBlobs = orderedBlobs.filter(blob => {
    if (kept + blob.size > options.limits.maxBytes) return true
    kept += blob.size
    return false
  })
  yield* Effect.forEach(staleBlobs, blob => fs.remove(path.join(options.blobDirectory, blob.name)), { discard: true })
  const removed = new Set(removedRuns.map(run => run.name))
  const removedBlobs = staleBlobs.map(blob => blob.name)
  const report = {
    runsRemoved: removedRuns.length,
    blobsRemoved: removedBlobs.length,
    bytesRemoved: staleBlobs.reduce((total, blob) => total + blob.size, 0),
    removedBlobs,
    runs: runs.filter(run => !removed.has(run.name)).map((run): KeptRun => ({ snapshotId: run.name, mtimeMs: run.mtime })),
  }
  // Identities and counts only: the pass names what it removed by hash, which a span annotates as numbers here.
  yield* Effect.annotateCurrentSpan({
    runsRemoved: report.runsRemoved,
    blobsRemoved: report.blobsRemoved,
    bytesRemoved: report.bytesRemoved,
  })

  return report
})
