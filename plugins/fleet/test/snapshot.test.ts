import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { SnapshotFailed, takeSnapshot } from '../src/index.ts'
import { platformLayer } from './cluster.ts'

/** The snapshot's own claims, with no worker or socket involved. */
it.live('a snapshot skips ignored directories and refuses a blob whose file changed after it was taken', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-snapshot-' })
    yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'node_modules', 'ignored'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, '.git'), { recursive: true })
    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'one\n')
    yield* fs.writeFileString(path.join(root, 'node_modules', 'ignored', 'index.js'), 'export {}')
    yield* fs.writeFileString(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')

    const snapshot = yield* takeSnapshot(root)
    assert.deepStrictEqual(
      snapshot.manifest.map(entry => entry.path),
      ['src/a.txt'],
    )
    assert.strictEqual(snapshot.bytes, 4)
    const hash = snapshot.manifest[0]?.hash
    assert.isDefined(hash)
    if (hash === undefined) return
    assert.strictEqual(new TextDecoder().decode(yield* snapshot.readBlob(hash)), 'one\n')
    const unknown = yield* Effect.flip(snapshot.readBlob('0000'))
    assert.strictEqual(unknown._tag, 'SnapshotFailed')
    assert.include(unknown.message, 'not part of this snapshot')

    yield* fs.writeFileString(path.join(root, 'src', 'a.txt'), 'two\n')
    const changed = yield* Effect.flip(snapshot.readBlob(hash))
    assert.isTrue(changed instanceof SnapshotFailed)
    assert.include(changed.message, 'changed after the snapshot')
  }).pipe(Effect.provide(platformLayer), Effect.scoped),
)
