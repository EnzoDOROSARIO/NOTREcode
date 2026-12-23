import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Option, Path, Queue, Stream } from 'effect'
import { watchTree } from '../src/watch-tree.ts'

/** macOS for the first milliseconds of an `fs.watch`, made permanent: ready is reported, and a write fires nothing. */
const silent = FileSystem.WatchBackend.of({
  register: (_directory, _stat, options) => Option.some(Stream.unwrap(Effect.sync(() => (options?.onReady?.(), Stream.never)))),
})

/**
 * Breaker finding B7 (verification/bench/hmr/README.md): Node's recursive `fs.watch` keeps the replaced inode after an editor's
 * atomic save and stops reporting that path on Linux. The tree watcher watches each directory non-recursively instead,
 * so a rename into a watched directory is an event on that directory however often the file is replaced, and a new
 * directory is watched when it appears.
 */
describe('watchTree', () => {
  it.live(
    'keeps reporting a file after repeated atomic rename-saves and watches a directory created later',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-watch-tree-' })
          const directory = path.join(root, 'src', 'ui')
          const file = path.join(directory, 'm.ts')
          yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(file, 'const first = 1\n')
          const events = yield* Queue.unbounded<FileSystem.WatchEvent>()
          const ready = yield* Deferred.make<void>()
          yield* Stream.runForEach(watchTree({ root, recursive: true, onReady: () => Deferred.doneUnsafe(ready, Effect.void) }), event =>
            Queue.offer(events, event),
          ).pipe(Effect.forkScoped)
          yield* Deferred.await(ready)

          const matching = (predicate: (event: FileSystem.WatchEvent) => boolean): Effect.Effect<FileSystem.WatchEvent> =>
            Effect.gen(function* () {
              const event = yield* Queue.take(events)
              if (predicate(event)) return event
              return yield* matching(predicate)
            })
          const at = (target: string) => (event: FileSystem.WatchEvent) => event.path === target
          const save = (text: string) =>
            Effect.gen(function* () {
              const temporary = `${file}.tmp`
              yield* fs.writeFileString(temporary, text)
              yield* fs.rename(temporary, file)
            })

          yield* save('const second = 2\n')
          yield* matching(at(file)).pipe(Effect.timeout('10 seconds'))
          yield* save('const third = 3\n')
          yield* matching(at(file)).pipe(Effect.timeout('10 seconds'))

          const added = path.join(root, 'src', 'new')
          const addedFile = path.join(added, 'n.ts')
          yield* fs.makeDirectory(added, { recursive: true })
          yield* fs.writeFileString(addedFile, 'const added = 4\n')
          const event = yield* matching(at(addedFile)).pipe(Effect.timeout('10 seconds'))
          assert.strictEqual(event.path, addedFile)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.live('reports what changed after it said ready and before events flow, once each, and nothing that did not change', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-watch-tree-' })
        const at = (...names: ReadonlyArray<string>) => path.join(root, ...names)
        yield* fs.makeDirectory(at('src'))
        for (const name of ['kept.ts', 'saved.ts', 'gone.ts']) yield* fs.writeFileString(at('src', name), 'const first = 1\n')
        const events = yield* Queue.unbounded<string>()
        const ready = yield* Deferred.make<void>()
        yield* Stream.runForEach(watchTree({ root, recursive: true, onReady: () => Deferred.doneUnsafe(ready, Effect.void) }), event =>
          Queue.offer(events, `${event._tag} ${path.relative(root, event.path)}`),
        ).pipe(Effect.provideService(FileSystem.WatchBackend, silent), Effect.forkScoped)
        yield* Deferred.await(ready)

        yield* fs.writeFileString(at('src', 'saved.ts'), 'const second = 22\n')
        yield* fs.remove(at('src', 'gone.ts'))
        yield* fs.makeDirectory(at('src', 'new'))
        yield* fs.writeFileString(at('src', 'new', 'n.ts'), 'const added = 3\n')

        const seen = yield* Queue.takeN(events, 4).pipe(Effect.timeout('8 seconds'))
        assert.deepStrictEqual(seen.toSorted(), ['Create src/new', 'Create src/new/n.ts', 'Remove src/gone.ts', 'Update src/saved.ts'])

        // A second change after the first was passed on: the later looks repeat none of the four.
        yield* fs.writeFileString(at('src', 'later.ts'), 'const later = 4\n')
        assert.strictEqual(yield* Queue.take(events).pipe(Effect.timeout('8 seconds')), 'Create src/later.ts')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a look that cannot read the tree reports no removal', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-watch-tree-' })
        yield* fs.writeFileString(path.join(root, 'kept.ts'), 'const kept = 1\n')
        const reads = yield* Queue.unbounded<void>()
        // The scan reads; the first look finds the process out of file handles; the next ones read again.
        let read = 0
        const failing = FileSystem.make({
          ...fs,
          readDirectoryEntries: directory =>
            Effect.andThen(
              Queue.offer(reads, undefined),
              Effect.suspend(() => ((read += 1) === 2 ? fs.readDirectoryEntries(path.join(directory, 'none')) : fs.readDirectoryEntries(directory))),
            ),
        })
        const events = yield* Queue.unbounded<string>()
        yield* Stream.runForEach(watchTree({ root }), event => Queue.offer(events, `${event._tag} ${path.relative(root, event.path)}`)).pipe(
          Effect.provideService(FileSystem.FileSystem, failing),
          Effect.provideService(FileSystem.WatchBackend, silent),
          Effect.forkScoped,
        )
        // The third read starts only once everything the failed look found was passed on.
        yield* Queue.takeN(reads, 3).pipe(Effect.timeout('8 seconds'))
        assert.deepStrictEqual(yield* Queue.clear(events), [])
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
