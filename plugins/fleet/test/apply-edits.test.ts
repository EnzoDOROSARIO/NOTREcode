import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { applyEdits } from '../src/apply-edits.ts'
import { FleetFailure } from '../src/contracts.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { live } from './cluster.ts'

/** The four shapes a run's patch meets: a path this side left alone, one it changed, one it edited the same way, one it deleted. */
const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-edits-' })
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* fs.writeFileString(path.join(root, 'kept.md'), 'kept base\n')
  yield* fs.writeFileString(path.join(root, 'same.md'), 'same base\n')
  yield* fs.writeFileString(path.join(root, 'gone.md'), 'gone base\n')

  return root
})

const text = (value: string) => new TextEncoder().encode(value)

describe('the files a run changed are applied to the workspace it was snapshotted from', () => {
  it.live(
    'an untouched path takes the run content, a concurrent edit keeps its bytes and is reported',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* workspace
          const snapshot = yield* takeSnapshot(root)
          // What this side did while the run was on the worker: one file edited, one edited the same way, nothing else.
          yield* fs.writeFileString(path.join(root, 'kept.md'), 'kept local\n')
          yield* fs.writeFileString(path.join(root, 'same.md'), 'same new\n')
          const applied = yield* applyEdits({
            root,
            manifest: snapshot.manifest,
            truncated: false,
            files: [
              { path: 'README.md', content: text('base\nrun\n') },
              { path: 'NOTES.md', content: text('# notes\n\nwritten on the worker\n') },
              { path: 'kept.md', content: text('kept remote\n') },
              { path: 'same.md', content: text('same new\n') },
              { path: 'gone.md', content: null },
            ],
          })
          assert.deepEqual([...applied.conflicts], ['kept.md'])
          assert.strictEqual(applied.changed, 3)
          assert.strictEqual(applied.truncated, false)
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'README.md')), 'base\nrun\n')
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'NOTES.md')), '# notes\n\nwritten on the worker\n')
          // The conflict is reported, never overwritten: the bytes this side wrote during the run are still there.
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'kept.md')), 'kept local\n')
          // The same edit on both sides is not a conflict, and a deletion this side did not touch goes through.
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'same.md')), 'same new\n')
          assert.isFalse(yield* fs.exists(path.join(root, 'gone.md')))
        }),
      ),
    10_000,
  )

  it.live(
    'a path outside the workspace is refused instead of written',
    () =>
      live(
        Effect.gen(function* () {
          const root = yield* workspace
          const snapshot = yield* takeSnapshot(root)
          const failure = yield* Effect.flip(
            applyEdits({ root, manifest: snapshot.manifest, truncated: false, files: [{ path: '../escape.md', content: text('nope\n') }] }),
          )
          assert.instanceOf(failure, FleetFailure)
          assert.include(failure.message, '../escape.md')
        }),
      ),
    10_000,
  )

  it.live(
    'a path through a symlink that leaves the workspace is refused instead of written',
    () =>
      live(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* workspace
          const outside = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-edits-outside-' })
          yield* fs.symlink(outside, path.join(root, 'link'))
          const snapshot = yield* takeSnapshot(root)
          const failure = yield* Effect.flip(
            applyEdits({ root, manifest: snapshot.manifest, truncated: false, files: [{ path: 'link/x', content: text('escaped\n') }] }),
          )
          assert.instanceOf(failure, FleetFailure)
          assert.include(failure.message, 'link/x')
          assert.isFalse(yield* fs.exists(path.join(outside, 'x')))
        }),
      ),
    10_000,
  )
})
