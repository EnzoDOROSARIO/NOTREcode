import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { threadsCreate, threadsWatch } from '@maocode/threads/contracts'
import { Effect, Layer, Queue, Stream } from 'effect'
import { local, type ProfileOptions } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** Runs `use` with a kernel of a fresh runtime on `home`. */
const runtimeOn = <A, E>(home: string, options: ProfileOptions, use: Effect.Effect<A, E, Kernel>) =>
  Effect.provide(use, local({ project: null, pluginLoad: 'off', ...options }).pipe(Layer.provide(environment({ MAOCODE_HOME: home }))))

/** Waits until the watcher of runtime A sees the thread runtime B created. */
const seenAcross = (home: string, options: ProfileOptions) =>
  runtimeOn(
    home,
    options,
    Effect.gen(function* () {
      const watcher = yield* Kernel
      const events = yield* Queue.unbounded<string>()
      yield* watcher.stream(threadsWatch, {}).pipe(
        Stream.runForEach(event => Queue.offer(events, JSON.stringify(event))),
        Effect.forkScoped,
      )
      yield* Queue.take(events) // the snapshot
      const created = yield* runtimeOn(
        home,
        options,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(threadsCreate, { title: 'from another process' })
        }),
      )
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- events arrive one at a time
      while (!(yield* Queue.take(events)).includes(created.id));
      return created.id
    }).pipe(Effect.scoped),
  )

describe('events backend', () => {
  // Two runtimes boot on one home (migrations, built-ins), the second while the first polls the same file: above the
  // 2 s default, and slower when the machine is loaded.
  it.live(
    'default backend on a file home is sqlite: a runtime sees what another runtime on the same home did, live',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // No `eventsBackend`: the library default. With an in-process default the watcher never sees the other runtime.
        assert.isString(yield* seenAcross(dirs.home, {}))
      }).pipe(Effect.provide(platform)),
    20_000,
  )
})
