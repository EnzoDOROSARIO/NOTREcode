import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Queue, Stream } from 'effect'
import { ConfigStores, type ConfigTarget } from '../src/config-store.ts'
import { platform, scratch } from './harness.ts'

/**
 * A store whose directory is not there yet follows that directory's parent, and the parent reports one thing only: an
 * entry with the directory's own name appeared. The document inside it is a file the parent never reports, because
 * watching a directory is not recursive — so unless the store re-arms at the directory itself, the first
 * `.maocode/config.json` a person or another process writes is never applied: a fresh installation's first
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

describe('a config store whose watched directory is not there yet', () => {
  // Live clock: the watchers are real file-system ones, and the watchdog is a real deadline, not a test-clock one.
  it.live(
    're-arms at the project .maocode directory and reports the config file that appeared with it, then its next edit',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const dirs = yield* scratch
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const maocode = path.join(dirs.project, '.maocode')
          const configFile = path.join(maocode, 'config.json')
          const store = yield* ConfigStores.file({ home: dirs.home, watchProject: dirs.project })
          const events = yield* Queue.unbounded<ConfigTarget>()
          yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
          // The parent is what exists, so it is the watcher that arms; the store buffers outside edits from here.
          yield* store.armed

          // A project that never had `.maocode` is the normal case: an unrelated file and directory in the same parent
          // are not a configuration change, and the parent event for them names neither `.maocode` nor `config.json`.
          yield* fs.writeFileString(path.join(dirs.project, 'README.md'), '# project\n')
          yield* fs.makeDirectory(path.join(dirs.project, 'notes'))
          assert.isTrue(yield* nothingArrived(events), 'a sibling file and directory published no config change')

          // The first configuration of this project, written from outside in one go: the directory and its document.
          yield* fs.makeDirectory(maocode, { recursive: true })
          yield* fs.writeFileString(configFile, JSON.stringify({ approvals: { mode: 'auto-edit' } }))
          assert.deepStrictEqual(yield* nextTarget(events, 'the project target for the first .maocode/config.json'), {
            scope: 'project',
            project: dirs.project,
          })

          // A second save: only a watcher on `.maocode` itself sees an edit of a file inside it.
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
})
