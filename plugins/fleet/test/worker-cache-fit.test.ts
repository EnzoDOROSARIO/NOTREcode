import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { pruneWorkerCache } from '../src/worker-cache.ts'

describe('worker cache blobs that do not fit', () => {
  it.live('removes only a newest blob larger than maxBytes and keeps the older ones that fit', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const blobDirectory = path.join(root, 'blobs')
      const runDirectory = path.join(root, 'runs')
      yield* fs.makeDirectory(blobDirectory, { recursive: true })
      yield* Effect.forEach(
        [
          ['old-1', 10, 1],
          ['old-2', 10, 2],
          ['huge', 30, 3],
        ] as const,
        ([name, bytes, mtime]) =>
          Effect.gen(function* () {
            const file = path.join(blobDirectory, name)
            yield* fs.writeFileString(file, 'x'.repeat(bytes))
            yield* fs.utimes(file, new Date(mtime * 1_000), new Date(mtime * 1_000))
          }),
        { discard: true },
      )
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 25, maxRuns: 20 } })
      assert.deepStrictEqual(report, { runsRemoved: 0, blobsRemoved: 1, bytesRemoved: 30 })
      assert.deepStrictEqual((yield* fs.readDirectory(blobDirectory)).toSorted(), ['old-1', 'old-2'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
