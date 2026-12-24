import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host/host'
import { Clock, Effect, FileSystem, Path, type Scope } from 'effect'
import { PageStore } from '../src/page-store.ts'
import { serveBuiltPage } from '../src/server/built-page.ts'

/** No process has this pid: it is above what Linux (2^22) and macOS (99,998) give out. */
const gonePid = 2 ** 30

interface Pruned {
  readonly made?: string
  /** What a process does with the store's builds before the clean-up. */
  readonly using?: (at: (name: string) => string) => Effect.Effect<unknown, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope>
}

/** A store whose builds were last used the given minutes ago, pruned once; answers the names that stay. */
const leftAfterPrune = Effect.fnUntraced(function* (builds: Readonly<Record<string, number>>, options: Pruned = {}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const store = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-page-store-' })
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
  yield* Effect.forEach(Object.keys(builds), name =>
    Effect.andThen(fs.makeDirectory(path.join(store, name)), fs.writeFileString(path.join(store, name, 'index.html'), '')),
  )
  if (options.using !== undefined) yield* options.using(name => path.join(store, name))
  yield* Effect.forEach(Object.entries(builds), ([name, minutes]) => fs.utimes(path.join(store, name), now - minutes * 60, now - minutes * 60))
  yield* PageStore.prune({ store, made: options.made ?? 'none' })

  return (yield* fs.readDirectory(store)).toSorted()
})

const many = (count: number, minutes: number, prefix: string) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`${prefix}${at}`, minutes]))

describe('the store of built pages', () => {
  it.live('drops a build nobody used for three hours, and keeps one a run may still read', () =>
    Effect.gen(function* () {
      const left = yield* leftAfterPrune({ ...many(8, 1, 'new'), hour: 60, old: 200, older: 600 })
      assert.deepStrictEqual(left, [...Object.keys(many(8, 1, 'new')), 'hour'].toSorted())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps the eight newest builds however old they are', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* leftAfterPrune(many(8, 5000, 'old'))).length, 8)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('holds at most forty builds on a busy day, except those used in the last half hour', () =>
    Effect.gen(function* () {
      assert.strictEqual((yield* leftAfterPrune(many(60, 45, 'busy'))).length, 40)
      assert.strictEqual((yield* leftAfterPrune(many(60, 10, 'fresh'))).length, 60)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('drops what a killed build left, and leaves a build in progress alone', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* leftAfterPrune({ '.killed': 200, '.building': 2 }), ['.building'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps a build a live process holds, whatever its age and the limit, and drops one whose process is gone', () =>
    Effect.gen(function* () {
      const fresh = many(45, 1, 'new')
      const { pid } = yield* Host
      const left = yield* leftAfterPrune(
        { ...fresh, held: 5000, left: 5000 },
        {
          using: at =>
            Effect.gen(function* () {
              yield* PageStore.hold({ directory: at('held'), pid: gonePid })
              yield* PageStore.hold({ directory: at('held'), pid })
              yield* PageStore.hold({ directory: at('left'), pid: gonePid })
            }),
        },
      )
      assert.deepStrictEqual(left, [...Object.keys(fresh), 'held'].toSorted())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('keeps the build a running server gives to browsers', () =>
    Effect.gen(function* () {
      const fresh = many(45, 1, 'new')
      const left = yield* leftAfterPrune(
        { ...fresh, served: 5000 },
        { using: at => serveBuiltPage({ directory: at('served'), host: '127.0.0.1', port: 0, transport: 'http://127.0.0.1:1', metas: () => [] }) },
      )
      assert.deepStrictEqual(left, [...Object.keys(fresh), 'served'].toSorted())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('always keeps the build just made', () =>
    Effect.gen(function* () {
      const fresh = many(45, 1, 'new')
      assert.deepStrictEqual(yield* leftAfterPrune({ ...fresh, made: 5000 }, { made: 'made' }), [...Object.keys(fresh), 'made'].toSorted())
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
