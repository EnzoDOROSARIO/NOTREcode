import { vi } from '@effect/vitest'
import { Clock, Console, Context, type Duration, Effect, FileSystem, Layer, Scheduler } from 'effect'
import { type ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'

/** Turns of the event loop with nothing in flight and nothing started, before time jumps. */
const quietTurns = 2

/** What keeps the clock still: a program by its name, a file operation with its path. */
type Holder = { readonly label: string; looks: number }

/** The programs of a command, without their arguments: those may hold a secret. */
const programsOf = (command: ChildProcess.Command): string =>
  command._tag === 'StandardCommand' ? command.command : `${programsOf(command.left)} | ${programsOf(command.right)}`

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
 *    program in-process, or leave out the plugin that starts it. A harness with every built-in plugin meets this on a Linux
 *    host with systemd, where keep-awake holds a `systemd-inhibit` for each running turn; elsewhere it can stay green.
 *    What has held the clock for five to ten real seconds while something sleeps is named once on stderr.
 * 4. Time does not advance between two steps that wait for nothing, so two rows written one after the other carry the same
 *    millisecond. An order by that time with a random id behind it is then a coin toss: a real fault, only rarer on the
 *    live clock. Break the tie by creation order in the product, not in the test.
 * 5. A fiber that yields for ever without a sleep, or an import that never ends, keeps the clock still, so a time limit on
 *    it never comes.
 */
const make = Effect.fnUntraced(function* (nameAfter: Duration.Input) {
  const files = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const testClock = yield* TestClock.make({ warningDelay: '1 hour' })
  // Starts at the host's time, so a file's modification time and the clock agree.
  yield* testClock.setTime(yield* testClock.withLive(Clock.currentTimeMillis))
  const runFork = Effect.runForkWith(yield* Effect.context())
  const state = { steps: 0, checking: false }
  const holders = new Set<Holder>()

  // A fiber that yields runs again on the event loop's next turn: each such step counts, or time would jump over its work.
  const scheduler = new Scheduler.MixedScheduler('async', run => {
    state.steps += 1
    const pending = setImmediate(run)

    return () => clearImmediate(pending)
  })

  const check = (seen: number, quiet: number, loaded = false): void => {
    setImmediate(() => {
      const next = testClock.stateUnsafe().sleeps[0]
      if (holders.size > 0 || next === undefined) {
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
  const begin = (label: string) =>
    Effect.sync(() => {
      const holder: Holder = { label, looks: 0 }
      holders.add(holder)
      state.steps += 1

      return holder
    })
  const end = (holder: Holder) =>
    Effect.sync(() => {
      holders.delete(holder)
      wake()
    })
  const counted = <A, E, R>(label: string, effect: Effect.Effect<A, E, R>) => Effect.acquireUseRelease(begin(label), () => effect, end)
  // On the host's own time: a holder seen by two looks in a row, while somebody sleeps, has held the clock for a whole round.
  const look = Effect.suspend(() => {
    if (testClock.stateUnsafe().sleeps.length === 0) return Effect.void
    const found = [...holders].filter(holder => (holder.looks += 1) === 2)

    return Effect.forEach(found, ({ label }) => Console.warn(`idle clock: ${label} is still running, so no sleep or timeout in this test can end`), {
      discard: true,
    })
  })
  // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- a diagnostic on the host's clock: no test waits for it
  yield* Effect.forkScoped(Effect.forever(Effect.andThen(testClock.withLive(Effect.sleep(nameAfter)), look)))
  const clock: Clock.Clock = { ...testClock, sleep: duration => Effect.andThen(Effect.sync(wake), testClock.sleep(duration)) }
  const labelOf = (name: string, [path]: ReadonlyArray<unknown>) => (typeof path === 'string' ? `${name} ${path}` : name)
  const count =
    <Args extends ReadonlyArray<unknown>, A, E, R>(name: string, operation: (...args: Args) => Effect.Effect<A, E, R>) =>
    (...args: Args) =>
      counted(labelOf(name, args), operation(...args))
  /** Counts the operation and what it leaves to its scope: closing the handle, removing the temporary folder. */
  const countScoped =
    <Args extends ReadonlyArray<unknown>, A, E, R>(name: string, operation: (...args: Args) => Effect.Effect<A, E, R>) =>
    (...args: Args) =>
      Effect.gen(function* () {
        const label = labelOf(name, args)
        let releasing: Holder | undefined
        // Finalizers run last to first: this one after the operation's own, the one below before it.
        yield* Effect.addFinalizer(() => (releasing === undefined ? Effect.void : end(releasing)))
        const made = yield* counted(label, operation(...args))
        yield* Effect.addFinalizer(() =>
          Effect.map(begin(`${label} (closing)`), holder => {
            releasing = holder
          }),
        )

        return made
      })
  const countedFile = (file: FileSystem.File): FileSystem.File => ({
    [FileSystem.FileTypeId]: FileSystem.FileTypeId,
    stat: counted('stat of an open file', file.stat),
    seek: (offset, from) => file.seek(offset, from),
    sync: counted('sync of an open file', file.sync),
    read: count('read on an open file', (buffer, options) => file.read(buffer, options)),
    readAlloc: count('readAlloc on an open file', (size, options) => file.readAlloc(size, options)),
    truncate: count('truncate on an open file', length => file.truncate(length)),
    write: count('write on an open file', buffer => file.write(buffer)),
    writeAll: count('writeAll on an open file', buffer => file.writeAll(buffer)),
  })
  const open = countScoped('open', files.open)
  // `FileSystem.make` derives the rest (`exists`, `readFileString`, `stream`, `sink`...) from these.
  const countedFiles = FileSystem.make({
    ...files,
    access: count('access', files.access),
    copy: count('copy', files.copy),
    copyFile: count('copyFile', files.copyFile),
    chmod: count('chmod', files.chmod),
    chown: count('chown', files.chown),
    link: count('link', files.link),
    lstat: count('lstat', files.lstat),
    makeDirectory: count('makeDirectory', files.makeDirectory),
    makeTempDirectory: count('makeTempDirectory', files.makeTempDirectory),
    makeTempDirectoryScoped: countScoped('makeTempDirectoryScoped', files.makeTempDirectoryScoped),
    makeTempFile: count('makeTempFile', files.makeTempFile),
    makeTempFileScoped: countScoped('makeTempFileScoped', files.makeTempFileScoped),
    open: (path, options) => Effect.map(open(path, options), countedFile),
    readDirectory: count('readDirectory', files.readDirectory),
    readDirectoryEntries: count('readDirectoryEntries', files.readDirectoryEntries),
    readFile: count('readFile', files.readFile),
    readLink: count('readLink', files.readLink),
    realPath: count('realPath', files.realPath),
    remove: count('remove', files.remove),
    rename: count('rename', files.rename),
    stat: count('stat', files.stat),
    symlink: count('symlink', files.symlink),
    truncate: count('truncate', files.truncate),
    utimes: count('utimes', files.utimes),
    writeFile: count('writeFile', files.writeFile),
  })
  const countedSpawner = ChildProcessSpawner.make(command =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(begin(`the program ${programsOf(command)}`), end)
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
  static readonly layer = Layer.effectContext(make('5 seconds'))
  /** The same clock with another real time between two looks at what holds it. */
  static readonly layerNaming = (after: Duration.Input) => Layer.effectContext(make(after))
}
