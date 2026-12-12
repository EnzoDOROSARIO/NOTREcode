import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Option, Stream } from 'effect'
import { ConfigStores, watchTargetOf } from '../src/config-store.ts'
import { platform, scratch } from './harness.ts'

/**
 * Which directory a config watcher watches, decided without touching the disk. A project without `.notrecode` is the
 * normal case: its `.notrecode/profiles` has a parent nobody created, and watching that path only produced a WARN about a
 * directory the user then had to wonder about.
 */
describe('watchTargetOf', () => {
  it('watches the directory itself when it exists', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/p/.notrecode', parent: '/p', exists: true, parentExists: true }), Option.some('/p/.notrecode'))
  })

  it('watches the parent while the directory is still to appear, the way a fresh installation home does', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/home/.notrecode', parent: '/home', exists: false, parentExists: true }), Option.some('/home'))
  })

  it('watches nothing when the parent is missing too, so a project without .notrecode stays quiet', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/p/.notrecode/profiles', parent: '/p/.notrecode', exists: false, parentExists: false }), Option.none())
  })

  it('watches nothing at a filesystem root', () => {
    assert.deepStrictEqual(watchTargetOf({ directory: '/', parent: '/', exists: false, parentExists: true }), Option.none())
  })
})

/**
 * The guarantee a boot leans on: a watcher installs on the first pull of `changes`, and `armed` resolves only once it can
 * buffer. Reading `changes` and then awaiting `armed` therefore reports the very next edit, which is what keeps a
 * configuration saved right after boot — the edit a person is most likely to make — from landing in the window where
 * nobody watched and waiting for a restart.
 */
describe('a file store arms its watchers', () => {
  it.effect(
    'reports an edit saved the moment `armed` resolves, with nothing between them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'auto-edit' } })
        const store = yield* ConfigStores.file({ home: dirs.home })
        const seen = yield* Deferred.make<{ readonly scope: string }>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Deferred.succeed(seen, target))))
        yield* store.armed
        // An editor's save: it goes through the file system, not the store's own write, so only the watcher can report it.
        yield* fs.writeFileString(dirs.installationFile, JSON.stringify({ approvals: { mode: 'plan' } }))
        // The wait is the event itself; a watcher that missed it fails this test on its own timeout, not on a sleep.
        assert.strictEqual((yield* Deferred.await(seen)).scope, 'installation')
      }).pipe(Effect.provide(platform)),
    // Waits on a real file-system event: over 2 s when the full suite saturates the CPU, the same reason the live
    // configuration test states its own budget.
    10_000,
  )
})
