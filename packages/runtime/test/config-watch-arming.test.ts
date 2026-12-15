import type { ConfigTarget } from '@notrecode/runtime-contracts/services'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Option, Path, Queue, Stream } from 'effect'
import { systemError } from 'effect/PlatformError'
import { ConfigStores } from '../src/config-store.ts'
import { platform, scratch } from './harness.ts'

/**
 * The real `FileSystem`, except that installing a watcher fails the way a full descriptor table or a refused directory
 * does. A fault injected on purpose: the platform offers no deterministic way to make `fs.watch` fail, and the store's
 * contract (a failed watcher is named, never swallowed) is what is under test, not the operating system.
 */
const unwatchable = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, real => ({
    ...real,
    watch: (path: string) =>
      Stream.fail(
        systemError({
          _tag: 'PermissionDenied',
          module: 'FileSystem',
          method: 'watch',
          pathOrDescriptor: path,
          description: 'the test refuses this watcher',
        }),
      ),
  })),
)

/**
 * Two things a config watcher owes the runtime, both learned from the `live-config.test.ts` run that failed on m1 for
 * two days (2026-12-14, instrumented: the edit was written 1 ms after `armed` and no watcher saw it):
 *
 * 1. a directory that exists is read once when its watcher arms, because a save that lands in the arm window fires no
 *    event (`alreadyThere` closed that window for a directory that did not exist yet, and only there);
 * 2. a watcher that could not install says so. `armed` still completes — boot must not hang — but silence is wrong: the
 *    runtime reports it as a health problem, which it can only do when the store remembers the reason.
 */

/** The next target the store publishes, or a failure naming what should have arrived: a bounded watchdog, not a sleep. */
const nextTarget = (events: Queue.Queue<ConfigTarget>) =>
  Queue.take(events).pipe(
    Effect.timeoutOption('5 seconds'),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error('the store published no target within 5 s')),
        onSome: target => Effect.succeed(target),
      }),
    ),
  )

describe('a config store arming on a directory that exists', () => {
  it.live(
    'publishes a document that was already on disk when its watcher armed, so a save in the arm window is not lost',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // Written before the store exists: no watcher can ever fire for it, so only the arm-time read can see it.
        yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'auto-edit' } })
        const store = yield* ConfigStores.file({ home: dirs.home })
        const events = yield* Queue.unbounded<ConfigTarget>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
        yield* store.armed

        assert.deepStrictEqual(yield* nextTarget(events), { scope: 'installation' })
        assert.deepStrictEqual(yield* store.unwatched, [], 'a watcher that installed reports nothing')
        assert.isTrue(yield* fs.exists(path.join(dirs.home, 'config.json')))
      }).pipe(Effect.provide(platform)),
    10_000,
  )
})

describe('a config store whose directory cannot be watched', () => {
  it.live(
    'arms anyway but names the directory and the reason, so the runtime can report a store nobody watches',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        const store = yield* ConfigStores.file({ home: dirs.home })
        const events = yield* Queue.unbounded<ConfigTarget>()
        yield* Effect.forkScoped(store.changes.pipe(Stream.runForEach(target => Queue.offer(events, target))))
        yield* store.armed

        const unwatched = yield* store.unwatched
        assert.isAbove(unwatched.length, 0, 'a watcher that failed is named, never swallowed by `armed`')
        assert.strictEqual(unwatched[0]?.directory, dirs.home)
        assert.include(unwatched[0]?.reason ?? '', 'PermissionDenied')
        assert.include(unwatched[0]?.recovery ?? '', 'config set')
      }).pipe(Effect.provide(Layer.merge(platform, unwatchable.pipe(Layer.provide(platform))))),
    10_000,
  )
})
