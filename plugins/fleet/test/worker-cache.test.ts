import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { pruneWorkerCache } from '../src/worker-cache.ts'

describe('worker cache retention', () => {
  it.live('keeps the newest blobs within maxBytes and the newest maxRuns snapshot directories', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const blobDirectory = path.join(root, 'blobs')
      const runDirectory = path.join(root, 'runs')
      yield* fs.makeDirectory(blobDirectory, { recursive: true })
      yield* Effect.forEach(
        [1, 2, 3, 4, 5],
        n =>
          Effect.gen(function* () {
            const blob = path.join(blobDirectory, `blob-${n}`)
            yield* fs.writeFileString(blob, 'x'.repeat(10))
            yield* fs.utimes(blob, new Date(n * 1_000), new Date(n * 1_000))
            const run = path.join(runDirectory, `snapshot-${n}`)
            yield* fs.makeDirectory(run, { recursive: true })
            yield* fs.utimes(run, new Date(n * 1_000), new Date(n * 1_000))
          }),
        { discard: true },
      )
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 25, maxRuns: 2 } })
      assert.deepStrictEqual(report, {
        runsRemoved: 3,
        blobsRemoved: 3,
        bytesRemoved: 30,
        removedBlobs: ['blob-3', 'blob-2', 'blob-1'],
        runs: [
          { snapshotId: 'snapshot-5', mtimeMs: 5_000 },
          { snapshotId: 'snapshot-4', mtimeMs: 4_000 },
        ],
      })
      assert.deepStrictEqual((yield* fs.readDirectory(blobDirectory)).toSorted(), ['blob-4', 'blob-5'])
      assert.deepStrictEqual((yield* fs.readDirectory(runDirectory)).toSorted(), ['snapshot-4', 'snapshot-5'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  /**
   * A pass that runs mid-session must not delete the directory of a run that is executing in it: it is older than the
   * budget allows, and a zero budget would remove every run directory, so the kept snapshot survives on the `keep` set
   * alone. What the pass removed and what it left come back in the report, which is what tells the coordinator what the
   * worker still holds.
   */
  it.live('never removes a kept run directory and reports what it removed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const blobDirectory = path.join(root, 'blobs')
      const runDirectory = path.join(root, 'runs')
      yield* fs.makeDirectory(blobDirectory, { recursive: true })
      yield* Effect.forEach(
        [1, 2, 3],
        n =>
          Effect.gen(function* () {
            const blob = path.join(blobDirectory, `blob-${n}`)
            yield* fs.writeFileString(blob, 'x'.repeat(10))
            yield* fs.utimes(blob, new Date(n * 1_000), new Date(n * 1_000))
            const run = path.join(runDirectory, `snapshot-${n}`)
            yield* fs.makeDirectory(run, { recursive: true })
            yield* fs.utimes(run, new Date(n * 1_000), new Date(n * 1_000))
          }),
        { discard: true },
      )
      const report = yield* pruneWorkerCache({
        blobDirectory,
        runDirectory,
        limits: { maxBytes: 0, maxRuns: 0 },
        keep: new Set(['snapshot-2']),
      })
      assert.deepStrictEqual(report.removedBlobs.toSorted(), ['blob-1', 'blob-2', 'blob-3'])
      assert.deepStrictEqual(report.runs, [{ snapshotId: 'snapshot-2', mtimeMs: 2_000 }])
      assert.deepStrictEqual((yield* fs.readDirectory(blobDirectory)).toSorted(), [])
      assert.deepStrictEqual((yield* fs.readDirectory(runDirectory)).toSorted(), ['snapshot-2'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a shared blob cache is not pruned while the runs this worker owns still are', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const blobDirectory = path.join(root, 'shared-blobs')
      const runDirectory = path.join(root, 'runs')
      yield* fs.makeDirectory(blobDirectory, { recursive: true })
      yield* fs.writeFileString(path.join(blobDirectory, 'blob-1'), 'x'.repeat(10))
      yield* fs.makeDirectory(path.join(runDirectory, 'snapshot-1'), { recursive: true })
      const report = yield* pruneWorkerCache({
        blobDirectory,
        runDirectory,
        limits: { maxBytes: 0, maxRuns: 0 },
        pruneBlobs: false,
      })
      assert.deepStrictEqual(report.removedBlobs, [])
      assert.deepStrictEqual(yield* fs.readDirectory(blobDirectory), ['blob-1'])
      assert.deepStrictEqual(yield* fs.readDirectory(runDirectory), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
