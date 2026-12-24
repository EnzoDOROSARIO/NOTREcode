import { Host } from '@notrecode/host/host'
import { Clock, Effect, FileSystem, Option, Path } from 'effect'

const minute = 60 * 1000

/** Builds that always stay, whatever their age: a few checkouts on different trees, about 36 MB each. */
const kept = 8
/** Each run that takes a build renews its time: past this, one that no live process holds goes. */
const unusedFor = 3 * 60 * minute
/** The most a busy machine holds: beyond it a build goes as soon as the longest run (20 min) is over. */
const most = 40
const unusedWhenFull = 30 * minute

/** The processes that use a build, inside it: one empty file each, named by its pid. */
const usersIn = '.users'

/**
 * Says that process `pid` reads the build in `directory`, so `prune` leaves it alone while that process lives. A build
 * that is gone or not writable is not an error here: whoever reads it next says so.
 */
const hold = Effect.fn('page build hold')(function* (use: { readonly directory: string; readonly pid: number }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const users = path.join(use.directory, usersIn)
  yield* fs.makeDirectory(users).pipe(Effect.ignore)
  yield* fs.writeFileString(path.join(users, String(use.pid)), '').pipe(Effect.ignore)
})

/** Whether a live process holds the build. A pid the system gave to another program since keeps it too: longer, never shorter. */
const isHeld = Effect.fn('page build held')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const host = yield* Host
  const users = yield* fs.readDirectory((yield* Path.Path).join(directory, usersIn)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

  return Option.isSome(yield* Effect.findFirst(users, pid => host.isAlive(Number(pid))))
})

/** Removes the builds nobody uses any more; `made`, the build this process just wrote, always stays. */
const prune = Effect.fn('page store prune')(function* (options: { readonly store: string; readonly made: string }) {
  const { store } = options
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const now = yield* Clock.currentTimeMillis
  const unusedOf = (name: string) =>
    fs.stat(path.join(store, name)).pipe(
      Effect.map(info => Option.map(info.mtime, at => now - at.getTime())),
      Effect.orElseSucceed(() => Option.none<number>()),
    )
  const entries = yield* Effect.forEach(yield* fs.readDirectory(store), name =>
    Effect.map(unusedOf(name), unused => Option.map(unused, since => ({ name, unused: since }))),
  ).pipe(Effect.map(found => found.flatMap(Option.toArray)))
  // A dot name is a build in progress, or one whose process was killed.
  const unfinished = entries.filter(entry => entry.name.startsWith('.') && entry.unused > unusedFor).map(entry => ({ ...entry, limit: unusedFor }))
  const old = entries
    .filter(entry => !entry.name.startsWith('.'))
    .toSorted((a, b) => a.unused - b.unused)
    .map((entry, place) => ({ ...entry, limit: place >= most ? unusedWhenFull : unusedFor, place }))
    .filter(entry => entry.place >= kept && entry.unused > entry.limit && entry.name !== options.made)
  yield* Effect.forEach(
    [...unfinished, ...old],
    entry =>
      Effect.gen(function* () {
        const directory = path.join(store, entry.name)
        if (yield* isHeld(directory)) return
        // Read again: a run may have taken it while the others were removed.
        if (!Option.exists(yield* unusedOf(entry.name), unused => unused > entry.limit)) return
        // Out of the way in one step, so nobody finds a build that is half gone.
        const going = entry.name.startsWith('.') ? directory : path.join(store, `.${entry.name}`)
        if (going !== directory) yield* fs.rename(directory, going)
        yield* fs.remove(going, { recursive: true, force: true })
      }).pipe(Effect.ignore),
    { discard: true },
  )
})

/** The machine's store of built pages (`page-build.ts`): who uses a build, and which ones go. */
export const PageStore = { hold, prune }
