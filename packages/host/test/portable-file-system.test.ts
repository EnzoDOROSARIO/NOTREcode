import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, PlatformError, Ref } from 'effect'
import { PortableFileSystem } from '../src/portable-file-system.ts'

/** A file system whose `rename` answers `reason` the first `failures` times, as Windows does while a scanner holds the file. */
const lockedFor = (failures: number, reason: 'PermissionDenied' | 'Busy' | 'NotFound') =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const calls = yield* Ref.make(0)

    const flaky: FileSystem.FileSystem = {
      ...fs,
      rename: (oldPath, newPath) =>
        Effect.flatMap(
          Ref.getAndUpdate(calls, count => count + 1),
          count =>
            count < failures
              ? Effect.fail(PlatformError.systemError({ _tag: reason, module: 'FileSystem', method: 'rename', pathOrDescriptor: newPath }))
              : fs.rename(oldPath, newPath),
        ),
    }
    return { flaky, calls }
  })

describe('the file system on Windows', () => {
  // The real clock: the retry waits a few milliseconds between attempts.
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect('is the platform file system itself off Windows', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(PortableFileSystem.portable(fs, 'linux'), fs)
        assert.strictEqual(PortableFileSystem.portable(fs, 'darwin'), fs)
      }),
    )

    it.effect('waits out a rename refused for a moment, and keeps a lasting failure as it is', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-portable-fs-' })
          const locked = yield* lockedFor(3, 'PermissionDenied')
          yield* fs.writeFileString(`${directory}/a.tmp`, 'new')
          yield* PortableFileSystem.portable(locked.flaky, 'win32').rename(`${directory}/a.tmp`, `${directory}/a.json`)
          assert.strictEqual(yield* fs.readFileString(`${directory}/a.json`), 'new')
          assert.strictEqual(yield* Ref.get(locked.calls), 4, 'three refusals, then the rename that went through')
          // A missing file is no lock: it fails at once, without a retry.
          const missing = yield* lockedFor(1, 'NotFound')
          const error = yield* Effect.flip(PortableFileSystem.portable(missing.flaky, 'win32').rename(`${directory}/b.tmp`, `${directory}/b.json`))
          assert.strictEqual(error.reason._tag, 'NotFound')
          assert.strictEqual(yield* Ref.get(missing.calls), 1)
        }),
      ),
    )
  })
})
