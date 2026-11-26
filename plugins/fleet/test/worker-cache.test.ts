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
      assert.deepStrictEqual(report, { runsRemoved: 3, blobsRemoved: 3, bytesRemoved: 30 })
      assert.deepStrictEqual((yield* fs.readDirectory(blobDirectory)).toSorted(), ['blob-4', 'blob-5'])
      assert.deepStrictEqual((yield* fs.readDirectory(runDirectory)).toSorted(), ['snapshot-4', 'snapshot-5'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
