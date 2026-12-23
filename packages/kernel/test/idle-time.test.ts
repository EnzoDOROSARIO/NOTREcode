/* oxlint-disable notrecode/no-wall-clock-in-tests -- every sleep here is on the idle clock under test, which jumps over it */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Clock, Deferred, Effect, Fiber, FileSystem, Layer, Path, Ref } from 'effect'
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

  it.live('stands still while a child process runs', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make('sleep', ['0.05'])), handle => handle.exitCode))
      const first = yield* Effect.raceFirst(Effect.as(child, 'child'), Effect.as(Effect.sleep(second), 'clock'))
      assert.strictEqual(first, 'child')
    }).pipe(Effect.provide(platform)),
  )

  it.live('stands still while a file operation is in flight', () =>
    Effect.gen(function* () {
      const { fs, file } = yield* log
      yield* fs.writeFile(file, new Uint8Array(16_000_000))
      const first = yield* Effect.raceFirst(Effect.as(fs.readFile(file), 'file'), Effect.as(Effect.sleep(second), 'clock'))
      assert.strictEqual(first, 'file')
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
