import { Effect, FileSystem, Option, Path } from 'effect'

export interface WorkerCacheLimits {
  /** Bytes of content-addressed blobs kept; the least recently written go first. Default 2 GiB. */
  readonly maxBytes: number
  /** Materialized snapshot directories kept; the oldest go first. Default 20. */
  readonly maxRuns: number
}

export const defaultWorkerCacheLimits: WorkerCacheLimits = { maxBytes: 2 * 1024 ** 3, maxRuns: 20 }

interface Stored {
  readonly name: string
  readonly size: number
  readonly mtime: number
}

const listStored = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(directory)
    return yield* Effect.forEach(
      names,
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
 * Bounds a worker's cache before it advertises it: removes the oldest snapshot directories past `maxRuns`, then, newest
 * first, keeps each blob that still fits in `maxBytes` and removes the rest. Materialized files are hard links, so a
 * removed blob never breaks a kept snapshot. It runs at worker start only: mid-session the coordinator counts on the
 * blobs it sent.
 */
export const pruneWorkerCache = Effect.fn('fleet worker cache prune')(function* (options: {
  readonly blobDirectory: string
  readonly runDirectory: string
  readonly limits: WorkerCacheLimits
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fs.makeDirectory(options.runDirectory, { recursive: true })
  const runs = (yield* listStored(options.runDirectory)).toSorted((left, right) => right.mtime - left.mtime)
  const staleRuns = runs.slice(options.limits.maxRuns)
  yield* Effect.forEach(staleRuns, run => fs.remove(path.join(options.runDirectory, run.name), { recursive: true }), { discard: true })

  const blobs = (yield* listStored(options.blobDirectory)).toSorted((left, right) => right.mtime - left.mtime || left.name.localeCompare(right.name))
  let kept = 0
  const staleBlobs = blobs.filter(blob => {
    if (kept + blob.size > options.limits.maxBytes) return true
    kept += blob.size
    return false
  })
  yield* Effect.forEach(staleBlobs, blob => fs.remove(path.join(options.blobDirectory, blob.name)), { discard: true })
  const report = {
    runsRemoved: staleRuns.length,
    blobsRemoved: staleBlobs.length,
    bytesRemoved: staleBlobs.reduce((total, blob) => total + blob.size, 0),
  }
  yield* Effect.annotateCurrentSpan(report)
  return report
})
