import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Digest } from 'effect/crypto'
import { Effect, FileSystem, Option, Path } from 'effect'
import { captureTree, defaultLimits, restoreTree } from '../src/blobs.ts'

const digestService = Digest.Digest.pipe(Effect.provide(Digest.layerWebCrypto))

/** Blob capture and restore work on a real temporary tree; the store is replaced by an in-memory map. */
describe.concurrent('content-addressed file snapshots', () => {
  it.live(
    'hashes every file (identical content once), ignores VCS/generated directories, and restores the tree',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const digest = yield* digestService
        const root = yield* fs.makeTempDirectoryScoped()
        yield* fs.writeFileString(path.join(root, 'a.txt'), 'one\n')
        yield* fs.writeFileString(path.join(root, 'dup.txt'), 'one\n')
        yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'src/b.txt'), 'two\n')
        yield* fs.makeDirectory(path.join(root, 'node_modules/x'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'node_modules/x/ignored.txt'), 'generated\n')
        yield* fs.makeDirectory(path.join(root, '.jj'), { recursive: true })
        yield* fs.writeFileString(path.join(root, '.jj/repo'), 'vcs\n')

        const snapshot = yield* captureTree({ fs, path, digest, limits: defaultLimits }, root)
        assert.deepStrictEqual(
          snapshot.files.map(file => file.path),
          ['a.txt', 'dup.txt', 'src/b.txt'],
        )
        assert.strictEqual(snapshot.byteCount, 12)
        assert.isFalse(snapshot.truncated)
        const hashes = new Map(snapshot.files.map(file => [file.hash, file.bytes]))
        assert.strictEqual(hashes.size, 2, 'identical content shares one content address')

        // Diverge: edit one file, delete another, add a new one.
        yield* fs.writeFileString(path.join(root, 'a.txt'), 'changed\n')
        yield* fs.remove(path.join(root, 'src/b.txt'))
        yield* fs.writeFileString(path.join(root, 'later.txt'), 'new\n')

        const restored = yield* restoreTree(
          { fs, path, digest, limits: defaultLimits },
          {
            root,
            recorded: snapshot.files.map(file => ({ path: file.path, hash: file.hash })),
            readBlob: hash => Effect.succeed(Option.fromNullishOr(hashes.get(hash))),
          },
        )
        assert.deepStrictEqual(restored, { restored: 2, removed: 1 })
        assert.strictEqual(yield* fs.readFileString(path.join(root, 'a.txt')), 'one\n')
        assert.strictEqual(yield* fs.readFileString(path.join(root, 'src/b.txt')), 'two\n')
        assert.isFalse(yield* fs.exists(path.join(root, 'later.txt')))

        // Restoring again is a no-op: the tree already equals the snapshot.
        const again = yield* restoreTree(
          { fs, path, digest, limits: defaultLimits },
          {
            root,
            recorded: snapshot.files.map(file => ({ path: file.path, hash: file.hash })),
            readBlob: hash => Effect.succeed(Option.fromNullishOr(hashes.get(hash))),
          },
        )
        assert.deepStrictEqual(again, { restored: 0, removed: 0 })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'a file over the per-file limit is left out and marks the capture truncated',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const digest = yield* digestService
        const root = yield* fs.makeTempDirectoryScoped()
        yield* fs.writeFileString(path.join(root, 'small.txt'), 'ok\n')
        yield* fs.writeFileString(path.join(root, 'big.txt'), 'x'.repeat(64))
        const snapshot = yield* captureTree({ fs, path, digest, limits: { ...defaultLimits, maxFileBytes: 8 } }, root)
        assert.deepStrictEqual(
          snapshot.files.map(file => file.path),
          ['small.txt'],
        )
        assert.isTrue(snapshot.truncated)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.live(
    'the total byte budget stops the capture and marks it truncated',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const digest = yield* digestService
        const root = yield* fs.makeTempDirectoryScoped()
        yield* fs.writeFileString(path.join(root, 'a.txt'), 'aaaa\n')
        yield* fs.writeFileString(path.join(root, 'b.txt'), 'bbbb\n')
        const snapshot = yield* captureTree({ fs, path, digest, limits: { ...defaultLimits, maxTotalBytes: 5 } }, root)
        assert.deepStrictEqual(
          snapshot.files.map(file => file.path),
          ['a.txt'],
        )
        assert.isTrue(snapshot.truncated)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )

  // Quality session 2026-12-13: the hint said "raise the checkpoint snapshot limits", which no setting or command
  // reaches, and "a version-controlled thread workspace" while the project already was one.
  it.live(
    'an automatic capture over the limits names the one step that avoids copying: a thread workspace',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const digest = yield* digestService
        const root = yield* fs.makeTempDirectoryScoped()
        yield* fs.writeFileString(path.join(root, 'a.txt'), 'a\n')
        yield* fs.writeFileString(path.join(root, 'b.txt'), 'b\n')
        const refused = yield* Effect.flip(captureTree({ fs, path, digest, limits: { ...defaultLimits, maxFiles: 1 } }, root, { requireComplete: true }))
        assert.include(refused.message, 'exceeds 1 files')
        assert.include(refused.hint, 'notre chat --workspace')
        assert.notInclude(refused.hint, 'raise the checkpoint snapshot limits')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    10_000,
  )
})
