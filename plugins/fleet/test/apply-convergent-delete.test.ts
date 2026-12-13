import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { applyEdits } from '../src/apply-edits.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { live } from './cluster.ts'

/** A workspace holding the file the deletion tests remove, snapshotted before this side touches it. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-edits-' })
  yield* fs.writeFileString(path.join(root, 'gone.md'), 'gone base\n')
  yield* fs.writeFileString(path.join(root, 'kept.md'), 'kept base\n')

  return root
})

describe('a deletion both sides made converges instead of conflicting', () => {
  it.live(
    'a file deleted here and on the worker applies with no change and no conflict',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* workspace
          const snapshot = yield* takeSnapshot(root)
          // This side deleted the file while the run was on the worker; the run deleted it too.
          yield* fs.remove(path.join(root, 'gone.md'))
          const applied = yield* applyEdits({ root, manifest: snapshot.manifest, truncated: false, files: [{ path: 'gone.md', content: null }] })
          assert.deepStrictEqual({ changed: applied.changed, conflicts: [...applied.conflicts] }, { changed: 0, conflicts: [] })
        }),
      ),
    10_000,
  )

  it.live(
    'the same deletion applied twice changes one path, then none',
    () =>
      live(
        Effect.gen(function* () {
          const root = yield* workspace
          const snapshot = yield* takeSnapshot(root)
          const files = [{ path: 'gone.md', content: null }]
          const first = yield* applyEdits({ root, manifest: snapshot.manifest, truncated: false, files })
          assert.deepStrictEqual({ changed: first.changed, conflicts: [...first.conflicts] }, { changed: 1, conflicts: [] })
          // A retried apply must not report the deletion it already did as a conflict.
          const second = yield* applyEdits({ root, manifest: snapshot.manifest, truncated: false, files })
          assert.deepStrictEqual({ changed: second.changed, conflicts: [...second.conflicts] }, { changed: 0, conflicts: [] })
        }),
      ),
    10_000,
  )

  it.live(
    'a local edit against a remote delete still conflicts and keeps its bytes',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* workspace
          const snapshot = yield* takeSnapshot(root)
          // An edit here against a deletion on the worker is a real disagreement, not a convergence.
          yield* fs.writeFileString(path.join(root, 'kept.md'), 'local\n')
          const applied = yield* applyEdits({ root, manifest: snapshot.manifest, truncated: false, files: [{ path: 'kept.md', content: null }] })
          assert.deepStrictEqual({ changed: applied.changed, conflicts: [...applied.conflicts] }, { changed: 0, conflicts: ['kept.md'] })
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'kept.md')), 'local\n')
        }),
      ),
    10_000,
  )
})
