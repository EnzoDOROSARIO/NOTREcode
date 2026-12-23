import { Deferred, type Duration, Effect, Fiber, FileSystem, Option, Path, Queue, Ref, Scope, Stream, type PlatformError } from 'effect'

/** One directory as it was read: each entry's stamp by name. A file's stamp moves with a save, a directory's never does. */
type Listing = ReadonlyMap<string, string>

/** A directory tree as the watcher sees it: every directory to watch, parents first, and what each held. */
type TreeSnapshot = ReadonlyMap<string, Listing>

const directoryStamp = 'directory'

/** Waits between the looks at a tree after its watchers armed; events were lost for under 10 ms (macOS 27, Node 24). */
const settleLooks: ReadonlyArray<Duration.Input> = ['100 millis', '400 millis', '1500 millis']

/** How long a change a look found waits for its own event, which goes first when there is one. */
const eventGrace: Duration.Input = '50 millis'

/** Dependency and hidden directories are never part of a source tree a person edits. */
const skippedDirectory = (relative: string) => relative.split(/[\\/]/u).some(part => part === 'node_modules' || part.startsWith('.'))

/**
 * Watches a directory, recursively when asked, by watching every directory in it non-recursively.
 *
 * Node's recursive `fs.watch` keeps watching the replaced inode after an editor's atomic save (write a temporary file and
 * rename it over the source): on Linux the next saves of that file fire nothing at all (breaker finding B7, verification/
 * bench/hmr/README.md; Node 24 `lib/internal/fs/recursive_watch.js`). A non-recursive watch on the parent directory sees every
 * rename into it, whoever replaced the inode, so a save keeps firing for as long as the server runs. New directories are
 * picked up when they appear, their files reported once, and a removed directory's watchers closed.
 *
 * On macOS `fs.watch` returns a few milliseconds before events flow, so a save in that time fires nothing (the pairing
 * test, 2026-12-23). `settleLooks` read each newly watched tree again and report what changed since the scan and had no event.
 *
 * Events carry absolute paths. The stream's first pull installs every watcher, and `onReady` fires once they can buffer
 * events; a root that does not exist fails the stream before that.
 */
export const watchTree = (options: {
  readonly root: string
  readonly recursive?: boolean
  readonly onReady?: () => void
}): Stream.Stream<FileSystem.WatchEvent, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Stream.callback<FileSystem.WatchEvent, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>(queue =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(options.root)
      const recursive = options.recursive ?? false
      // A missing root is the caller's watcher failing, exactly as `fs.watch` fails it: before anything is installed.
      yield* fs.stat(root)
      const watchers = yield* Ref.make(new Map<string, Effect.Effect<void>>())

      /** The names that had an event, for each directory still being looked at. */
      const settling = new Map<string, Set<string>>()

      /** What a directory holds now; empty when it cannot be read. */
      const list = (directory: string): Effect.Effect<Listing> =>
        fs.readDirectoryEntries(directory).pipe(
          Effect.flatMap(
            Effect.forEach(
              entry =>
                entry.type === 'Directory'
                  ? Effect.succeed([[entry.name, directoryStamp] as const])
                  : fs.stat(path.join(directory, entry.name)).pipe(
                      Effect.map(info => [
                        [entry.name, [info.size, Option.getOrNull(info.ino), Option.getOrUndefined(info.mtime)?.getTime()].join(':')] as const,
                      ]),
                      // Gone since the directory was read.
                      Effect.orElseSucceed(() => []),
                    ),
              { concurrency: 8 },
            ),
          ),
          Effect.map(entries => new Map(entries.flat())),
          Effect.orElseSucceed((): Listing => new Map()),
        )

      /** `directory` and, when recursive, every directory under it, skipping dependencies and hidden folders. */
      const scan: (directory: string) => Effect.Effect<TreeSnapshot> = directory =>
        Effect.gen(function* () {
          const listing = yield* list(directory)
          const children = recursive
            ? [...listing].flatMap(([name, stamp]) => {
                const child = path.join(directory, name)
                return stamp === directoryStamp && !skippedDirectory(path.relative(root, child)) ? [child] : []
              })
            : []
          const nested = yield* Effect.forEach(children, scan, { concurrency: 8 })

          return new Map([[directory, listing] as const, ...nested.flatMap(each => [...each])])
        })

      const forgetWatcher = (directory: string) =>
        Ref.update(watchers, current => {
          settling.delete(directory)
          const next = new Map(current)
          next.delete(directory)
          return next
        })

      const stopWatcher = (directory: string) =>
        Effect.gen(function* () {
          const stop = (yield* Ref.get(watchers)).get(directory)
          if (stop === undefined) return false
          yield* forgetWatcher(directory)
          yield* stop

          return true
        })

      const stopTree = (directory: string) =>
        Effect.gen(function* () {
          const prefix = `${directory}${path.sep}`
          const keys = [...(yield* Ref.get(watchers)).keys()].filter(key => key === directory || key.startsWith(prefix))
          yield* Effect.forEach(keys, key => stopWatcher(key), { concurrency: 'unbounded', discard: true })
        })

      const watchDirectory: (directory: string, awaitReady: boolean) => Effect.Effect<boolean, never, Scope.Scope> = (directory, awaitReady) =>
        Effect.gen(function* () {
          if ((yield* Ref.get(watchers)).has(directory)) return true
          const ready = yield* Deferred.make<void>()
          const run = fs.watch(directory, { recursive: false, onReady: () => Deferred.doneUnsafe(ready, Effect.void) }).pipe(
            Stream.runForEach(event => onEvent(directory, event)),
            Effect.catch(error =>
              Effect.gen(function* () {
                // A directory that vanished stops being watched; the root failing is the watcher's own failure.
                yield* forgetWatcher(directory)
                if (directory === root) yield* Queue.fail(queue, error)
              }),
            ),
          )
          const fiber = yield* Effect.forkScoped(run)
          yield* Ref.update(watchers, current => new Map(current).set(directory, Fiber.interrupt(fiber)))
          if (!awaitReady) return true
          return yield* Effect.raceFirst(Deferred.await(ready).pipe(Effect.as(true)), Fiber.join(fiber).pipe(Effect.as(false)))
        })

      /**
       * What changed in `directory` since `before` and had no event. A name a look could not read is removed only when it
       * is surely gone: a read that failed for a moment is not a removal.
       */
      const missedIn = (directory: string, before: Listing, told: ReadonlySet<string>) =>
        Effect.gen(function* () {
          const now = yield* list(directory)
          const landed = [...now]
            .filter(([name, stamp]) => before.get(name) !== stamp && !told.has(name))
            .map(([name]): FileSystem.WatchEvent => ({ _tag: before.has(name) ? 'Update' : 'Create', path: path.join(directory, name) }))
          const unread = [...before.keys()].filter(name => !now.has(name) && !told.has(name)).map(name => path.join(directory, name))
          const gone = yield* Effect.filter(unread, file =>
            fs.exists(file).pipe(
              Effect.map(exists => !exists),
              Effect.orElseSucceed(() => false),
            ),
          )

          return [...landed, ...gone.map((file): FileSystem.WatchEvent => ({ _tag: 'Remove', path: file }))]
        })

      /**
       * Looks at a newly watched tree again until its watchers surely report, and passes on what they did not. A directory
       * that was removed meanwhile, or removed and watched anew, is not this tree's any more.
       */
      const settle = (snapshot: TreeSnapshot, told: ReadonlyMap<string, Set<string>>): Effect.Effect<void, never, Scope.Scope> =>
        Effect.gen(function* () {
          const own = () => [...told].filter(([directory, names]) => settling.get(directory) === names)
          for (const wait of settleLooks) {
            yield* Effect.sleep(wait)
            const missed = yield* Effect.forEach(
              own(),
              ([directory, names]) =>
                Effect.map(missedIn(directory, snapshot.get(directory) ?? new Map(), names), events => events.map(event => ({ directory, names, event }))),
              { concurrency: 8 },
            )
            if (missed.flat().length === 0) continue
            yield* Effect.sleep(eventGrace)
            for (const { directory, names, event } of missed.flat())
              if (settling.get(directory) === names && !names.has(path.basename(event.path))) yield* onEvent(directory, event)
          }
          for (const [directory] of own()) settling.delete(directory)
        })

      /** Watches every directory of a scanned tree and looks at it again in the background. False when its first one cannot be watched. */
      const watchScanned = (snapshot: TreeSnapshot) =>
        Effect.gen(function* () {
          const told = new Map([...snapshot.keys()].map(directory => [directory, new Set<string>()] as const))
          for (const [directory, names] of told) settling.set(directory, names)
          const started = yield* Effect.forEach(snapshot.keys(), directory => watchDirectory(directory, true), { concurrency: 1 })
          yield* Effect.forkScoped(settle(snapshot, told))

          return started[0] === true
        })

      const ensureTree: (directory: string) => Effect.Effect<void, never, Scope.Scope> = directory =>
        Effect.gen(function* () {
          if ((yield* Ref.get(watchers)).has(directory)) return
          const snapshot = yield* scan(directory)
          yield* watchScanned(snapshot)
          const files = [...snapshot].flatMap(([parent, listing]) =>
            [...listing].flatMap(([name, stamp]) => (stamp === directoryStamp ? [] : [path.join(parent, name)])),
          )
          yield* Effect.forEach(files, file => Queue.offer(queue, { _tag: 'Create', path: file }), { discard: true })
        })

      const onEvent: (directory: string, event: FileSystem.WatchEvent) => Effect.Effect<void, never, Scope.Scope> = (directory, event) =>
        Effect.gen(function* () {
          const absolute = path.resolve(directory, event.path)
          settling.get(directory)?.add(path.basename(absolute))
          yield* Queue.offer(queue, { ...event, path: absolute })
          if (!recursive) return
          if (event._tag === 'Create') {
            const info = yield* fs.stat(absolute).pipe(Effect.option)
            if (Option.exists(info, each => each.type === 'Directory')) yield* ensureTree(absolute)
          }
          if (event._tag === 'Remove') yield* stopTree(absolute)
        })

      if (yield* watchScanned(yield* scan(root))) options.onReady?.()
    }),
  )
