/* oxlint-disable notrecode/no-wall-clock-in-tests -- every sleep here is on the idle clock under test, which jumps over it */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Clock, Console, Deferred, Effect, Exit, Fiber, FileSystem, Layer, Path, Ref, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { IdleTime } from './idle-time.ts'

const platform = IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer))
const second = 1000
const hour = 3_600_000

const elapsed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const from = yield* Clock.currentTimeMillis
    yield* effect

    return (yield* Clock.currentTimeMillis) - from
  })

/** A log that only grows, watched by its size: the shape of the landing consumer, whose three planted faults these are. */
const log = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-idle-time-' }), 'log')
  yield* fs.writeFileString(file, '')
  const size = Effect.map(fs.stat(file), info => info.size)
  const append = fs.writeFileString(file, 'row\n', { flag: 'a' })
  /** Until the size is no longer `seen`, or the poll is due; it looks each `lookMillis`. */
  const change = Effect.fnUntraced(function* (seen: Effect.Success<typeof size>, lookMillis: number) {
    const end = (yield* Clock.currentTimeMillis) + hour
    while ((yield* Clock.currentTimeMillis) < end) {
      yield* Effect.sleep(lookMillis)
      if ((yield* size) !== seen) return
    }
  })

  return { fs, file, size, append, change }
})

describe('the idle clock', () => {
  it.live('jumps over an hour nothing else happens in', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* elapsed(Effect.sleep(hour)), hour)
    }).pipe(Effect.provide(platform)),
  )

  it.live('wakes sleeps in the order they are due', () =>
    Effect.gen(function* () {
      const order = yield* Ref.make<ReadonlyArray<number>>([])
      const wait = (millis: number) =>
        Effect.andThen(
          Effect.sleep(millis),
          Ref.update(order, list => [...list, millis]),
        )
      yield* Effect.all([wait(hour), wait(second), wait(60 * second)], { concurrency: 'unbounded' })
      assert.deepStrictEqual(yield* Ref.get(order), [second, 60 * second, hour])
    }).pipe(Effect.provide(platform)),
  )

  it.live('stands still while a fiber hands over its turn many times without waiting', () =>
    Effect.gen(function* () {
      const steps = yield* Ref.make(0)
      // A plain loop: `Effect.repeat` sleeps between its rounds, which the clock already counts.
      const work = Effect.forEach(Array.from({ length: 200 }), () =>
        Effect.andThen(
          Effect.yieldNow,
          Ref.update(steps, n => n + 1),
        ),
      )
      assert.strictEqual(yield* elapsed(Effect.timeoutOption(work, second)), 0)
      assert.strictEqual(yield* Ref.get(steps), 200)
    }).pipe(Effect.provide(platform)),
  )

  it.live('stands still while a child process runs', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make('sleep', ['0.05'])), handle => handle.exitCode))
      const first = yield* Effect.raceFirst(Effect.as(child, 'child'), Effect.as(Effect.sleep(second), 'clock'))
      assert.strictEqual(first, 'child')
    }).pipe(Effect.provide(platform)),
  )

  it.live('names the program that holds it while something sleeps, without its arguments', () =>
    Effect.gen(function* () {
      const said = yield* Deferred.make<string>()
      const heard: Console.Console = { ...globalThis.console, warn: line => void Deferred.doneUnsafe(said, Effect.succeed(String(line))) }
      const program = Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        // Ends only when it is killed, as `systemd-inhibit` does: its input stays open and nobody writes to it.
        yield* spawner.spawn(ChildProcess.make('cat', ['-', 'secret'], { stdin: 'pipe' }))
        yield* Effect.forkScoped(Effect.sleep(second))

        return yield* Deferred.await(said)
      })
      const quick = IdleTime.layerNaming('10 millis').pipe(Layer.provideMerge(NodeServices.layer))
      const line = yield* program.pipe(Effect.scoped, Effect.provide(quick), Effect.provideService(Console.Console, heard))
      assert.strictEqual(line, 'idle clock: the program cat is still running, so no sleep or timeout in this test can end')
    }),
  )

  it.live('stands still while a file operation is in flight', () =>
    Effect.gen(function* () {
      const { fs, file } = yield* log
      yield* fs.writeFile(file, new Uint8Array(16_000_000))
      const first = yield* Effect.raceFirst(Effect.as(fs.readFile(file), 'file'), Effect.as(Effect.sleep(second), 'clock'))
      assert.strictEqual(first, 'file')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  const megabytes = new Uint8Array(16_000_000)
  const through = {
    'writes and syncs a handle': (fs: FileSystem.FileSystem, file: string) =>
      Effect.flatMap(fs.open(file, { flag: 'w' }), handle => Effect.andThen(handle.writeAll(megabytes), handle.sync)),
    'reads a handle': (fs: FileSystem.FileSystem, file: string) => Effect.flatMap(fs.open(file), handle => handle.readAlloc(megabytes.length)),
    'reads a stream': (fs: FileSystem.FileSystem, file: string) => Stream.runDrain(fs.stream(file)),
    'writes a sink': (fs: FileSystem.FileSystem, file: string) => Stream.run(Stream.make(megabytes), fs.sink(file)),
  }
  for (const [name, work] of Object.entries(through))
    it.live(`stands still while a fiber ${name}`, () =>
      Effect.gen(function* () {
        const { fs, file } = yield* log
        yield* fs.writeFile(file, megabytes)
        assert.strictEqual(yield* elapsed(Effect.scoped(Effect.raceFirst(work(fs, file), Effect.sleep(second)))), 0)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    )

  it.live('stands still while a scope closes its handles and removes its temporary folders', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const scope = yield* Scope.make()
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-idle-time-' }).pipe(Scope.provide(scope))
      yield* Effect.forEach(
        Array.from({ length: 50 }, (_, index) => `${folder}/${String(index)}`),
        file => fs.open(file, { flag: 'w' }).pipe(Scope.provide(scope)),
      )
      const closing = Effect.raceFirst(Effect.asVoid(Scope.close(scope, Exit.void)), Effect.sleep(second))
      assert.strictEqual(yield* elapsed(closing), 0)
      assert.isFalse(yield* fs.exists(folder))
    }).pipe(Effect.provide(platform)),
  )

  it.live('jumps again after an open that failed and a handle that closed', () =>
    Effect.gen(function* () {
      const { fs, file } = yield* log
      yield* Effect.scoped(Effect.ignore(fs.open(`${file}/none`)))
      yield* Effect.scoped(fs.open(file))
      assert.strictEqual(yield* elapsed(Effect.sleep(hour)), hour)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

describe('the idle clock shows a fault in how a program waits', () => {
  /** How long a row waits for a waiter that looks each `lookMillis`. */
  const heardAfter = (lookMillis: number) =>
    Effect.gen(function* () {
      const { append, change, size } = yield* log
      const waiter = yield* Effect.forkChild(change(yield* size, lookMillis))
      yield* Effect.sleep(second / 2)
      yield* append
      return yield* elapsed(Fiber.join(waiter))
    }).pipe(Effect.scoped, Effect.provide(platform))

  it.live('a waiter that looks only when its poll is due', () =>
    Effect.gen(function* () {
      assert.isAtMost(yield* heardAfter(second), second)
      assert.isAtLeast(yield* heardAfter(hour), hour - second)
    }),
  )

  /** Turns in ten seconds of a loop that writes a row each turn; `seen` is taken before or after that row. */
  const turns = (seenAfterOwnRow: boolean) =>
    Effect.gen(function* () {
      const { append, change, size } = yield* log
      const count = yield* Ref.make(0)
      const turn = Effect.gen(function* () {
        yield* Ref.update(count, n => n + 1)
        const before = yield* size
        yield* append
        yield* change(seenAfterOwnRow ? yield* size : before, second)
      })
      yield* Effect.timeoutOption(Effect.forever(turn), 10 * second + 1)
      return yield* Ref.get(count)
    }).pipe(Effect.scoped, Effect.provide(platform))

  it.live('a loop whose own row starts its next turn', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* turns(true), 1)
      assert.isAtLeast(yield* turns(false), 10)
    }),
  )

  it.live('stands still while a module loads on first use', () =>
    Effect.gen(function* () {
      const load = Effect.promise(() => import('./late-module.ts')).pipe(Effect.map(module => module.late))
      const before = yield* Clock.currentTimeMillis
      assert.isTrue(yield* Effect.raceFirst(load, Effect.as(Effect.sleep(second), false)))
      assert.strictEqual((yield* Clock.currentTimeMillis) - before, 0)
    }).pipe(Effect.provide(platform)),
  )

  /** Whether a successor that took the lease, then died, still counts as alive at the end of the watch. */
  const aliveAtEnd = (readAgain: boolean) =>
    Effect.gen(function* () {
      const { append, change, file, fs, size } = yield* log
      const taken = yield* Deferred.make<void>()
      const successor = Effect.gen(function* () {
        yield* Effect.sleep(2 * second)
        yield* append
        yield* Deferred.await(taken)
        yield* Effect.sleep(5 * second)
        yield* fs.truncate(file)
      })
      const running = yield* Effect.forkChild(successor)
      yield* change(yield* size, second)
      const owner = yield* fs.readFileString(file)
      yield* Deferred.succeed(taken, undefined)
      yield* Effect.sleep(60 * second)
      yield* Fiber.join(running)

      return (readAgain ? yield* fs.readFileString(file) : owner) !== ''
    }).pipe(Effect.scoped, Effect.provide(platform))

  it.live('a watch that reads the successor once', () =>
    Effect.gen(function* () {
      assert.isFalse(yield* aliveAtEnd(true))
      assert.isTrue(yield* aliveAtEnd(false))
    }),
  )
})
