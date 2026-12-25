import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, Fiber, Schema, Scope, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { contribute } from '../src/contribution.ts'
import { makeKernel } from '../src/kernel.ts'
import { KernelHandle, type KernelShape, type PinRef } from '../src/kernel-service.ts'
import { type AnyOperation, defineOperation } from '../src/operation.ts'
import { definePlugin, type Plugin } from '../src/plugin.ts'
import { repeatWhileCurrent } from '../src/repeat-while-current.ts'
import { coreThreads, threadsList } from './fixtures.ts'

const toolOperation = (name: string) =>
  defineOperation({ id: `remote.${name}`, kind: 'query', input: Schema.Struct({}), output: Schema.String, description: `remote tool ${name}` })

/** A plugin whose operations and version follow a catalog it learns at runtime (a remote tool list). */
const catalogPlugin = (catalog: { names: ReadonlyArray<string> }): Plugin => {
  let operations: ReadonlyArray<AnyOperation> = []
  return {
    id: 'catalog',
    get version() {
      return `1.0.0+${catalog.names.join(',')}`
    },
    get operations() {
      return operations
    },
    setup: Effect.sync(() => {
      const defined = catalog.names.map(toolOperation)
      operations = defined
      return defined.map(operation => contribute(operation).impl({ name: 'remote', run: () => Effect.succeed(operation.id) }))
    }),
  }
}

const ids = (kernel: KernelShape) => Effect.map(kernel.operations, operations => operations.map(operation => operation.id).sort())

describe('refresh', () => {
  it.live('rebuilds the same plugin objects, so a getter-based plugin publishes operations it learned since', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const catalog = { names: ['a'] }
        const kernel = yield* makeKernel([coreThreads, catalogPlugin(catalog)])
        assert.include(yield* ids(kernel), 'remote.a')
        catalog.names = ['a', 'b']
        const info = yield* kernel.refresh()
        assert.deepStrictEqual(info.changes.changed, ['catalog'])
        assert.include(yield* ids(kernel), 'remote.b')
        assert.strictEqual(yield* kernel.invokeEncoded('remote.b', {}), 'remote.b')
      }),
    ),
  )

  it.live('keeps the plugin set of a later reload (a hot plugin host swapping its files)', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const catalog = { names: ['a'] }
        const dynamic = catalogPlugin(catalog)
        const kernel = yield* makeKernel([dynamic])
        yield* kernel.reload([dynamic, coreThreads])
        catalog.names = ['c']
        yield* kernel.refresh()
        const now = yield* ids(kernel)
        assert.include(now, threadsList.id)
        assert.include(now, 'remote.c')
        assert.notInclude(now, 'remote.a')
      }),
    ),
  )

  it.live('an interrupted rebuild closes the scopes of the setups it already ran, so nothing they started outlives it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const setups = { holder: 0, blocker: 0 }
        const closed: Array<number> = []
        const holderReady = yield* Deferred.make<void>()
        const holder = definePlugin({
          id: 'holder',
          version: '1.0.0',
          setup: Effect.gen(function* () {
            setups.holder += 1
            const setup = setups.holder
            yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(setup)))
            if (setup === 2) yield* Deferred.succeed(holderReady, undefined)

            return []
          }),
        })
        const blocker = definePlugin({
          id: 'blocker',
          version: '1.0.0',
          setup: Effect.gen(function* () {
            setups.blocker += 1
            if (setups.blocker === 2) yield* Effect.never

            return []
          }),
        })
        const kernel = yield* makeKernel([holder, blocker])
        const rebuild = yield* Effect.forkChild(kernel.refresh())
        yield* Deferred.await(holderReady)
        yield* Fiber.interrupt(rebuild)
        assert.deepStrictEqual(closed, [2], 'the half-built generation closed; the serving one stays open')
      }),
    ),
  )

  it.live('a kernel that closes during a rebuild closes the generation that rebuild made too, and starts no later one', () =>
    Effect.gen(function* () {
      const closed: Array<number> = []
      const rebuilding = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      let setups = 0
      const holder = definePlugin({
        id: 'holder',
        version: '1.0.0',
        setup: Effect.gen(function* () {
          const setup = ++setups
          yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(setup)))
          if (setup === 2) {
            yield* Deferred.succeed(rebuilding, undefined)
            yield* Deferred.await(go)
          }

          return []
        }),
      })
      const scope = yield* Scope.make()
      const kernel = yield* makeKernel([holder]).pipe(Scope.provide(scope))
      const rebuild = yield* Effect.forkChild(kernel.refresh())
      yield* Deferred.await(rebuilding)
      yield* Scope.close(scope, Exit.void)
      assert.deepStrictEqual(closed, [1], 'the serving generation closed with the kernel')
      yield* Deferred.succeed(go, undefined)
      const ended = yield* Fiber.await(rebuild)
      assert.deepStrictEqual(closed, [1, 2], 'the generation built meanwhile closed as well')
      assert.isTrue(Exit.hasInterrupts(ended), 'the rebuild did not go live')
      yield* Effect.exit(kernel.refresh())
      assert.strictEqual(setups, 2, 'a closed kernel sets nothing up again')
    }),
  )

  it.live('a rebuild interrupted while it closes the generation it may not put live still closes every plugin of it', () =>
    Effect.gen(function* () {
      const closed: Array<string> = []
      const rebuilding = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      const closing = yield* Deferred.make<void>()
      const finish = yield* Deferred.make<void>()
      const setups = { slow: 0, last: 0 }
      const slow = definePlugin({
        id: 'slow',
        version: '1.0.0',
        setup: Effect.gen(function* () {
          const setup = ++setups.slow
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              if (setup === 2) {
                yield* Deferred.succeed(closing, undefined)
                yield* Deferred.await(finish)
              }
              closed.push(`slow ${setup}`)
            }),
          )
          if (setup === 2) {
            yield* Deferred.succeed(rebuilding, undefined)
            yield* Deferred.await(go)
          }

          return []
        }),
      })
      const last = definePlugin({
        id: 'last',
        version: '1.0.0',
        setup: Effect.gen(function* () {
          const setup = ++setups.last
          yield* Effect.addFinalizer(() => Effect.sync(() => closed.push(`last ${setup}`)))

          return []
        }),
      })
      const scope = yield* Scope.make()
      const kernel = yield* makeKernel([slow, last]).pipe(Scope.provide(scope))
      const rebuild = yield* Effect.forkChild(kernel.refresh())
      yield* Deferred.await(rebuilding)
      yield* Scope.close(scope, Exit.void)
      yield* Deferred.succeed(go, undefined)
      yield* Deferred.await(closing)
      const stop = yield* Effect.forkChild(Fiber.interrupt(rebuild), { startImmediately: true })
      yield* Deferred.succeed(finish, undefined)
      yield* Fiber.join(stop)
      assert.deepStrictEqual(closed, ['slow 1', 'last 1', 'slow 2', 'last 2'])
    }),
  )
})

describe('KernelHandle', () => {
  it.live('a forked fiber reaches the kernel once it is live; calling it during the first setup fails with a hint', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const reached = yield* Deferred.make<ReadonlyArray<string>>()
        const duringSetup = yield* Deferred.make<string>()
        const watcher = definePlugin({
          id: 'watcher',
          version: '1.0.0',
          setup: Effect.gen(function* () {
            const handle = yield* KernelHandle
            const early = yield* Effect.flip(handle.current)
            yield* Deferred.succeed(duringSetup, early.message)
            yield* Effect.forkScoped(Effect.flatMap(handle.ready, kernel => Effect.flatMap(ids(kernel), operations => Deferred.succeed(reached, operations))))

            return []
          }),
        })
        const kernel = yield* makeKernel([coreThreads, watcher])
        assert.match(yield* Deferred.await(duringSetup), /KernelHandle\.ready/)
        assert.deepStrictEqual(yield* Deferred.await(reached), yield* ids(kernel))
        // A later generation's setup sees the live kernel at once.
        const later = yield* Deferred.make<boolean>()
        const reloaded = yield* Deferred.make<ReadonlyArray<string>>()
        const added = toolOperation('reload')
        const second = definePlugin({
          id: 'second',
          version: '1.0.0',
          operations: [added],
          setup: Effect.gen(function* () {
            const handle = yield* KernelHandle
            const exit = yield* Effect.exit(handle.current)
            yield* Deferred.succeed(later, exit._tag === 'Success')
            yield* Effect.forkScoped(
              Effect.flatMap(handle.ready, kernel => Effect.flatMap(ids(kernel), operations => Deferred.succeed(reloaded, operations))),
              {
                startImmediately: true,
              },
            )

            return []
          }),
        })
        yield* kernel.reload([coreThreads, second])
        assert.isTrue(yield* Deferred.await(later))
        assert.include(yield* Deferred.await(reloaded), added.id)
      }),
    ),
  )

  it.live('a retired generation closes although a fiber its own setup forked still follows a stream', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const feed = defineOperation({ id: 'feed.follow', kind: 'subscription', input: Schema.Struct({}), output: Schema.Number })
        const source = definePlugin({
          id: 'feed',
          version: '1.0.0',
          operations: [feed],
          setup: Effect.succeed([contribute(feed).impl({ name: 'first-then-never', run: () => Stream.concat(Stream.make(1), Stream.never) })]),
        })
        const closed: Array<Deferred.Deferred<void>> = []
        const following: Array<Deferred.Deferred<void>> = []
        const follower = (generation: number) =>
          definePlugin({
            id: 'follower',
            version: `1.0.${generation}`,
            setup: Effect.gen(function* () {
              const done = yield* Deferred.make<void>()
              const started = yield* Deferred.make<void>()
              closed.push(done)
              following.push(started)
              yield* Effect.addFinalizer(() => Deferred.succeed(done, undefined))
              const handle = yield* KernelHandle
              yield* Effect.forkScoped(
                Effect.flatMap(handle.ready, kernel => Stream.runForEach(kernel.stream(feed, {}), () => Deferred.succeed(started, undefined))),
              )

              return []
            }),
          })
        const kernel = yield* makeKernel([source, follower(0)])
        yield* Deferred.await(following[0]!)
        yield* kernel.reload([source, follower(1)])
        yield* Deferred.await(following[1]!)
        yield* kernel.reload([source, follower(2)])
        const retiredClosed = yield* Effect.all([Deferred.await(closed[0]!), Deferred.await(closed[1]!)]).pipe(Effect.timeoutOption('1 second'))
        assert.strictEqual(retiredClosed._tag, 'Some')
      }),
    ),
  )

  it.live('a fiber that asks only after a reload still learns the plugins of its own generation', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const ask = yield* Deferred.make<void>()
        const answers = [yield* Deferred.make<PinRef>(), yield* Deferred.make<PinRef>()] as const
        const asking = (version: string, answer: Deferred.Deferred<PinRef>) => {
          const operation = toolOperation('asking')
          return definePlugin({
            id: 'asking',
            version,
            operations: [operation],
            setup: Effect.gen(function* () {
              const handle = yield* KernelHandle
              yield* Effect.forkScoped(
                Effect.andThen(
                  Deferred.await(ask),
                  Effect.flatMap(handle.own, own => Deferred.succeed(answer, own)),
                ),
              )

              return [contribute(operation).impl({ name: 'remote', run: () => Effect.succeed(version) })]
            }),
          })
        }
        const kernel = yield* makeKernel([asking('1.0.0', answers[0])])
        const first = yield* kernel.pin
        yield* kernel.reload([asking('2.0.0', answers[1])])
        yield* Deferred.succeed(ask, undefined)
        assert.deepStrictEqual(yield* Deferred.await(answers[0]), { identity: first.identity, plugins: ['asking@1.0.0'] })
        assert.deepStrictEqual((yield* Deferred.await(answers[1])).plugins, ['asking@2.0.0'])
        yield* first.release
      }),
    ),
  )

  it.effect('a repeated background pass ends with its generation, although a pinned run keeps that generation open', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const passes: Array<number> = []
        let setups = 0
        const sweeper = definePlugin({
          id: 'sweeper',
          version: '1.0.0',
          setup: Effect.gen(function* () {
            const setup = ++setups
            const handle = yield* KernelHandle
            yield* Effect.forkScoped(
              Effect.andThen(
                handle.ready,
                Effect.sync(() => passes.push(setup)),
              ).pipe(repeatWhileCurrent(handle, '1 minute')),
            )

            return []
          }),
        })
        const kernel = yield* makeKernel([coreThreads, sweeper])
        yield* TestClock.adjust('1 minute')
        assert.deepStrictEqual(passes, [1, 1])
        yield* kernel.pin
        yield* kernel.refresh()
        yield* TestClock.adjust('3 minutes')
        assert.deepStrictEqual(passes, [1, 1, 2, 2, 2, 2])
      }),
    ),
  )
})
