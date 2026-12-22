import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Context, Deferred, Effect, Fiber, FileSystem, Layer, Path } from 'effect'
import { ArtifactStore, filesystemArtifactStore } from '../src/blob-store.ts'

const hex = 'cd'.padEnd(64, '0')

describe('filesystem artifact store', () => {
  // 2026-12-22: a chat-bridge test's teardown failed with ENOTEMPTY on home/artifacts/sha256/cd. Its scope interrupted a
  // turn while the step recorder wrote the system prompt: the fiber left, the file write it had started did not, and the
  // temporary file landed while the directory was being removed. An interrupted write now finishes before it returns.
  it.effect('an interrupt during a write waits for the blob to be in place, so nothing is written after it returns', () =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* real.makeTempDirectoryScoped()
      const writing = yield* Deferred.make<void>()
      // The real file system, with a signal when the store starts writing the bytes: the interrupt lands inside the write.
      const signalling: FileSystem.FileSystem = {
        ...real,
        writeFile: (file, data, options) => Effect.andThen(Deferred.succeed(writing, undefined), real.writeFile(file, data, options)),
      }
      const store = Context.get(
        yield* Layer.build(filesystemArtifactStore({ root }).pipe(Layer.provide(Layer.succeed(FileSystem.FileSystem, signalling)))),
        ArtifactStore,
      )
      const writer = yield* Effect.forkChild(store.write(`sha256:${hex}`, new Uint8Array(4 * 1024 * 1024).fill(7)))
      yield* Deferred.await(writing)
      yield* Fiber.interrupt(writer)
      assert.deepStrictEqual(yield* real.readDirectory(path.join(root, 'sha256', 'cd')), [hex])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
