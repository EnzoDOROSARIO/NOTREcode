import type { ConfigTarget } from '@notrecode/runtime-contracts/services'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Queue, Stream } from 'effect'
import { ConfigStores } from '../src/config-store.ts'
import { platform, scratch } from './harness.ts'

/**
 * A store whose directory is not there yet follows that directory's parent, and the parent reports one thing only: an
 * entry with the directory's own name appeared. The document inside it is a file the parent never reports, because
 * watching a directory is not recursive — so unless the store re-arms at the directory itself, the first
 * `.notrecode/config.json` a person or another process writes is never applied: a fresh installation's first
 * configuration waited for a restart.
 */

/** The next target the store publishes, or a failure naming what should have arrived: a bounded watchdog, not a sleep. */
const nextTarget = (events: Queue.Queue<ConfigTarget>, expected: string) =>
  Queue.take(events).pipe(
    Effect.timeoutOption('5 seconds'),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error(`no config change arrived: expected ${expected} within 5 s`)),
        onSome: target => Effect.succeed(target),
      }),
    ),
  )

/** What the store published while nothing that belongs to it happened: an empty answer at a bounded deadline. */
const nothingArrived = (events: Queue.Queue<ConfigTarget>) => Effect.map(Queue.take(events).pipe(Effect.timeoutOption('500 millis')), Option.isNone)

/**
 * Waits for the store to go quiet. A target means "this document may have changed", so the file the store was armed on
 * can be published twice — once from the directory's contents and once from the event that created it — and a repeat is
 * not a change. Draining them here keeps the next target the one the test caused.
 */
const settle = (events: Queue.Queue<ConfigTarget>): Effect.Effect<void> =>
  Queue.take(events).pipe(Effect.timeoutOption('500 millis'), Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: () => settle(events) })))

describe('a config store whose watched directory is not there yet', () => {
  // Live clock: the watchers are real file-system ones, and the watchdog is a real deadline, not a test-clock one.
  it.live(
    're-arms at the project .notrecode directory and reports the config file that appeared with it, then its next edit',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const notrecode = path.join(dirs.project, '.notrecode')
          const configFile = path.join(notrecode, 'config.json')
          const store = yield* ConfigStores.file({ home: dirs.home, watchProject: dirs.project })
          const events = yield* Queue.unbounded<ConfigTarget>()
          yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
          // The parent is what exists, so it is the watcher that arms; the store buffers outside edits from here.
          yield* store.armed

          // A project that never had `.notrecode` is the normal case: an unrelated file and directory in the same parent
          // are not a configuration change, and the parent event for them names neither `.notrecode` nor `config.json`.
          yield* fs.writeFileString(path.join(dirs.project, 'README.md'), '# project\n')
          yield* fs.makeDirectory(path.join(dirs.project, 'notes'))
          assert.isTrue(yield* nothingArrived(events), 'a sibling file and directory published no config change')

          // The first configuration of this project, written from outside in one go: the directory and its document.
          yield* fs.makeDirectory(notrecode, { recursive: true })
          yield* fs.writeFileString(configFile, JSON.stringify({ approvals: { mode: 'auto-edit' } }))
          assert.deepStrictEqual(yield* nextTarget(events, 'the project target for the first .notrecode/config.json'), {
            scope: 'project',
            project: dirs.project,
          })

          // A second save: only a watcher on `.notrecode` itself sees an edit of a file inside it.
          yield* settle(events)
          yield* fs.writeFileString(configFile, JSON.stringify({ approvals: { mode: 'plan' } }))
          assert.deepStrictEqual(yield* nextTarget(events, 'the project target for the second edit'), {
            scope: 'project',
            project: dirs.project,
          })
        }).pipe(Effect.provide(platform)),
      ),
    // Waits on real file-system events: over 2 s when the full suite saturates the CPU, the same reason the live
    // configuration test states its own budget.
    10_000,
  )

  it.live(
    'picks up a fresh installation home the same way: its first config.json arrives once the home appears',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          // The home directory itself does not exist yet; its parent, the temp root, does.
          const store = yield* ConfigStores.file({ home: dirs.home })
          const events = yield* Queue.unbounded<ConfigTarget>()
          yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
          yield* store.armed

          yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'auto-edit' } })
          assert.deepStrictEqual(yield* nextTarget(events, 'the installation target for the first home/config.json'), { scope: 'installation' })
        }).pipe(Effect.provide(platform)),
      ),
    10_000,
  )

  it.live(
    'keeps watching a directory that was already there, and publishes nothing for another file inside it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const notrecode = path.join(dirs.project, '.notrecode')
          // This project already has its `.notrecode`, so the store watches it directly: no parent phase at all.
          yield* dirs.writeJson(dirs.projectFile, { approvals: { mode: 'auto-edit' } })
          const store = yield* ConfigStores.file({ home: dirs.home, watchProject: dirs.project })
          const events = yield* Queue.unbounded<ConfigTarget>()
          yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
          yield* store.armed
          // macOS's FSEvents delivers the config.json write made just before the watcher armed after it armed (macOS 27
          // every time): drain it, so the README write below is the only thing that can publish.
          yield* settle(events)

          yield* fs.writeFileString(path.join(notrecode, 'README.md'), 'not a configuration\n')
          assert.isTrue(yield* nothingArrived(events), 'a file next to config.json published no config change')

          yield* fs.writeFileString(dirs.projectFile, JSON.stringify({ approvals: { mode: 'plan' } }))
          assert.deepStrictEqual(yield* nextTarget(events, 'the project target for an edit of an existing .notrecode'), {
            scope: 'project',
            project: dirs.project,
          })
        }).pipe(Effect.provide(platform)),
      ),
    10_000,
  )

  it.live(
    'releases both watchers with the store scope: a save afterwards publishes nothing and no finalizer throws',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const notrecode = path.join(dirs.project, '.notrecode')
          const configFile = path.join(notrecode, 'config.json')
          const store = yield* ConfigStores.file({ home: dirs.home, watchProject: dirs.project })
          const events = yield* Queue.unbounded<ConfigTarget>()
          // A consumer whose own scope ends: the parent watcher and the one it re-arms into are acquired in it, so both
          // are released here, and the file it was following is nobody's to report after that.
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
              yield* store.armed
              yield* fs.makeDirectory(notrecode, { recursive: true })
              yield* fs.writeFileString(configFile, JSON.stringify({ approvals: { mode: 'auto-edit' } }))
              assert.deepStrictEqual(yield* nextTarget(events, 'the project target for the file that created .notrecode'), {
                scope: 'project',
                project: dirs.project,
              })
              yield* settle(events)
            }),
          )

          yield* fs.writeFileString(configFile, JSON.stringify({ approvals: { mode: 'plan' } }))
          assert.isTrue(yield* nothingArrived(events), 'a save after the scope closed published nothing')
        }).pipe(Effect.provide(platform)),
      ),
    10_000,
  )
})
