import { vi } from '@effect/vitest'
import { Clock, Context, Effect, FileSystem, Layer, Scheduler } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'

/** Turns of the event loop with nothing in flight and nothing started, before time jumps. */
const quietTurns = 2

/**
 * Time that passes only while the program waits for it: the clock stands still while a file operation or a child process
 * is in flight, a module loads on first use (`import()`) or a fiber's next step is scheduled, and jumps to the soonest
 * sleep once nothing else can happen (Tokio's paused clock and Trio's autojump clock do the same). The program keeps its
 * real files, its real processes and its production intervals; a minute of polling costs the work it does, not a minute.
 *
 * Its five limits:
 *
 * 1. A case that says "long before the next poll" asserts the `Clock` time that passed (`currentTimeMillis` before and
 *    after). An hour's poll takes no real time here, so the test's own time limit no longer catches a waiter that slept
 *    through it.
 * 2. Module loads aside, it sees only the work that goes through the `FileSystem` (handles, streams and sinks included)
 *    and the `ChildProcessSpawner` it is built over. Time jumps past a wait on anything else, a socket, `watch` or a
 *    foreign promise: give that a signal.
 * 3. A child process that ends only when it is killed keeps the clock still, so a timeout on it never comes: run that
 *    program in-process instead.
 * 4. Time does not advance between two steps that wait for nothing, so two rows written one after the other carry the same
 *    millisecond. An order by that time with a random id behind it is then a coin toss: a real fault, only rarer on the
 *    live clock. Break the tie by creation order in the product, not in the test.
 * 5. A fiber that yields for ever without a sleep, or an import that never ends, keeps the clock still, so a time limit on
 *    it never comes.
 */
const make = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const testClock = yield* TestClock.make({ warningDelay: '1 hour' })
  // Starts at the host's time, so a file's modification time and the clock agree.
  yield* testClock.setTime(yield* testClock.withLive(Clock.currentTimeMillis))
  const runFork = Effect.runForkWith(yield* Effect.context())
  const state = { busy: 0, steps: 0, checking: false }

  // A fiber that yields runs again on the event loop's next turn: each such step counts, or time would jump over its work.
  const scheduler = new Scheduler.MixedScheduler('async', run => {
    state.steps += 1
    const pending = setImmediate(run)

    return () => clearImmediate(pending)
  })

  const check = (seen: number, quiet: number, loaded = false): void => {
    setImmediate(() => {
      const next = testClock.stateUnsafe().sleeps[0]
      if (state.busy > 0 || next === undefined) {
        state.checking = false
        return
      }
      if (state.steps !== seen) return check(state.steps, 0)
      if (quiet < quietTurns) return check(seen, quiet + 1, loaded)
      // Asked last, once per jump: it costs a turn of the timers. The quiet turns start over after it, for what a module's
      // end wakes.
      if (!loaded) {
        const settled = Effect.promise(() => vi.dynamicImportSettled())
        runFork(
          Effect.andThen(
            settled,
            Effect.sync(() => check(seen, 0, true)),
          ),
        )
        return
      }
      state.checking = false
      runFork(Effect.andThen(testClock.setTime(next[0]), Effect.sync(wake)))
    })
  }
  const wake = () => {
    state.steps += 1
    if (state.checking) return
    state.checking = true
    check(state.steps, 0)
  }
  const begin = Effect.sync(() => {
    state.busy += 1
    state.steps += 1
  })
  const end = Effect.sync(() => {
    state.busy -= 1
    wake()
  })
  const counted = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      begin,
      () => effect,
      () => end,
    )
  const clock: Clock.Clock = { ...testClock, sleep: duration => Effect.andThen(Effect.sync(wake), testClock.sleep(duration)) }
  const count =
    <Args extends ReadonlyArray<unknown>, A, E, R>(operation: (...args: Args) => Effect.Effect<A, E, R>) =>
    (...args: Args) =>
      counted(operation(...args))
  /** Counts the operation and what it leaves to its scope: closing the handle, removing the temporary folder. */
  const countScoped =
    <Args extends ReadonlyArray<unknown>, A, E, R>(operation: (...args: Args) => Effect.Effect<A, E, R>) =>
    (...args: Args) =>
      Effect.gen(function* () {
        let releasing = false
        // Finalizers run last to first: this one after the operation's own, the one below before it.
        yield* Effect.addFinalizer(() => (releasing ? end : Effect.void))
        const made = yield* counted(operation(...args))
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => {
            releasing = true
            return begin
          }),
        )

        return made
      })
  const countedFile = (file: FileSystem.File): FileSystem.File => ({
    [FileSystem.FileTypeId]: FileSystem.FileTypeId,
    stat: counted(file.stat),
    seek: (offset, from) => file.seek(offset, from),
    sync: counted(file.sync),
    read: count((buffer, options) => file.read(buffer, options)),
    readAlloc: count((size, options) => file.readAlloc(size, options)),
    truncate: count(length => file.truncate(length)),
    write: count(buffer => file.write(buffer)),
    writeAll: count(buffer => file.writeAll(buffer)),
  })
  const open = countScoped(files.open)
  // `FileSystem.make` derives the rest (`exists`, `readFileString`, `stream`, `sink`...) from these.
  const countedFiles = FileSystem.make({
    ...files,
    access: count(files.access),
    copy: count(files.copy),
    copyFile: count(files.copyFile),
    chmod: count(files.chmod),
    chown: count(files.chown),
    link: count(files.link),
    lstat: count(files.lstat),
    makeDirectory: count(files.makeDirectory),
    makeTempDirectory: count(files.makeTempDirectory),
    makeTempDirectoryScoped: countScoped(files.makeTempDirectoryScoped),
    makeTempFile: count(files.makeTempFile),
    makeTempFileScoped: countScoped(files.makeTempFileScoped),
    open: (path, options) => Effect.map(open(path, options), countedFile),
    readDirectory: count(files.readDirectory),
    readDirectoryEntries: count(files.readDirectoryEntries),
    readFile: count(files.readFile),
    readLink: count(files.readLink),
    realPath: count(files.realPath),
    remove: count(files.remove),
    rename: count(files.rename),
    stat: count(files.stat),
    symlink: count(files.symlink),
    truncate: count(files.truncate),
    utimes: count(files.utimes),
    writeFile: count(files.writeFile),
  })
  const countedSpawner = ChildProcessSpawner.make(command =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(begin, () => end)
      return yield* spawner.spawn(command)
    }),
  )

  return Context.make(Clock.Clock, clock).pipe(
    Context.add(Scheduler.Scheduler, scheduler),
    Context.add(FileSystem.FileSystem, countedFiles),
    Context.add(ChildProcessSpawner.ChildProcessSpawner, countedSpawner),
  )
})

/**
 * Provide it over the platform layer, in an `it.live` case: `IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer))`.
 * A harness gives its runtime that environment with `Layer.provideMerge(environment)`, never `Layer.provide(environment)`:
 * with `provide` the kernel gets this clock and the test body keeps the live one.
 */
export class IdleTime {
  static readonly layer = Layer.effectContext(make)
}
