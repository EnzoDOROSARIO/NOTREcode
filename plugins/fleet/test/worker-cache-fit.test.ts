import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { pruneWorkerCache } from '../src/worker-cache.ts'

interface Fixture {
  readonly blobDirectory: string
  readonly runDirectory: string
}

/** Writes one blob per `[name, bytes, mtimeSeconds]` entry, so no test needs a sleep to order them. */
const writeBlobs = (blobDirectory: string, spec: ReadonlyArray<readonly [string, number, number]>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Effect.forEach(
      spec,
      ([name, bytes, mtime]) =>
        Effect.gen(function* () {
          const file = path.join(blobDirectory, name)
          yield* fs.writeFileString(file, 'x'.repeat(bytes))
          yield* fs.utimes(file, new Date(mtime * 1_000), new Date(mtime * 1_000))
        }),
      { discard: true },
    )
  })

const prepare = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const fixture: Fixture = { blobDirectory: path.join(root, 'blobs'), runDirectory: path.join(root, 'runs') }
  yield* fs.makeDirectory(fixture.blobDirectory, { recursive: true })

  return fixture
})

const keptBlobs = (blobDirectory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return (yield* fs.readDirectory(blobDirectory)).toSorted()
  })

describe('worker cache blobs that do not fit', () => {
  it.live('removes only a newest blob larger than maxBytes and keeps the older ones that fit', () =>
    Effect.gen(function* () {
      const { blobDirectory, runDirectory } = yield* prepare
      yield* writeBlobs(blobDirectory, [
        ['old-1', 10, 1],
        ['old-2', 10, 2],
        ['huge', 30, 3],
      ])
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 25, maxRuns: 20 } })
      assert.deepStrictEqual(report, { runsRemoved: 0, blobsRemoved: 1, bytesRemoved: 30, removedBlobs: ['huge'], runs: [] })
      assert.deepStrictEqual(yield* keptBlobs(blobDirectory), ['old-1', 'old-2'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps blobs that fill maxBytes exactly', () =>
    Effect.gen(function* () {
      const { blobDirectory, runDirectory } = yield* prepare
      yield* writeBlobs(blobDirectory, [
        ['a', 10, 1],
        ['b', 10, 2],
      ])
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 20, maxRuns: 20 } })
      assert.deepStrictEqual(report, { runsRemoved: 0, blobsRemoved: 0, bytesRemoved: 0, removedBlobs: [], runs: [] })
      assert.deepStrictEqual(yield* keptBlobs(blobDirectory), ['a', 'b'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('breaks an mtime tie by name', () =>
    Effect.gen(function* () {
      const { blobDirectory, runDirectory } = yield* prepare
      yield* writeBlobs(blobDirectory, [
        ['a', 10, 5],
        ['b', 10, 5],
      ])
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 10, maxRuns: 20 } })
      assert.deepStrictEqual(report, { runsRemoved: 0, blobsRemoved: 1, bytesRemoved: 10, removedBlobs: ['b'], runs: [] })
      assert.deepStrictEqual(yield* keptBlobs(blobDirectory), ['a'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a zero budget removes every blob', () =>
    Effect.gen(function* () {
      const { blobDirectory, runDirectory } = yield* prepare
      yield* writeBlobs(blobDirectory, [
        ['a', 10, 1],
        ['b', 10, 2],
      ])
      const report = yield* pruneWorkerCache({ blobDirectory, runDirectory, limits: { maxBytes: 0, maxRuns: 20 } })
      assert.deepStrictEqual(report, { runsRemoved: 0, blobsRemoved: 2, bytesRemoved: 20, removedBlobs: ['b', 'a'], runs: [] })
      assert.deepStrictEqual(yield* keptBlobs(blobDirectory), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
