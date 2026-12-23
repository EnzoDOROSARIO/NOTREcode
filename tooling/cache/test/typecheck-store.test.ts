import * as NodeServices from '@effect/platform-node/NodeServices'
import { layerNode } from '@notrecode/host'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Path } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { type CacheContext, runTypecheck } from '../cache.ts'
import { type Entry, type Store, Stores } from '../store.ts'

/**
 * What a typecheck does with its passes once the check is over. The fixture is a git repository of three packages whose
 * `tooling/typecheck/main.ts` only prints its arguments and exits, so the units, their keys and the storing are the real ones and no checker runs.
 */
const layer = Layer.mergeAll(
  NodeServices.layer,
  layerNode,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

const names = ['a', 'b', 'c']

const fixture = Effect.fn('typecheck store fixture')(function* (input: { readonly exitCode: number; readonly stores: ReadonlyArray<Store> }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped()
  const files = {
    'package.json': '{"name":"fixture","private":true}',
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
    'tsconfig.json': '{"include":["packages/*/src"]}',
    'tooling/typecheck/main.ts': `console.log(process.argv.slice(2).join(' '))\nprocess.exitCode = ${String(input.exitCode)}\n`,
    ...Object.fromEntries(
      names.flatMap(name => [
        [`packages/${name}/package.json`, `{"name":"@fixture/${name}"}`],
        [`packages/${name}/src/index.ts`, `export const ${name} = 1\n`],
      ]),
    ),
  }
  for (const [file, text] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
    yield* fs.writeFileString(path.join(root, file), text)
  }
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'],
  ])
    yield* spawner.exitCode(ChildProcess.make('git', args, { cwd: root, stdin: 'ignore' }))
  const signer = Stores.signerFromSeed({ name: 'fixture', seed: (yield* Stores.generateSigner()).seed })

  return { cwd: root, stores: input.stores, trust: 'signed', trusted: { keys: [] }, signer, environment: {}, read: true } satisfies CacheContext
})

/** A store that keeps what it is given and answers a write once `width` writes are waiting on it together. */
const meetingStore = Effect.fn('meeting store')(function* (width: number) {
  const met = yield* Deferred.make<void>()
  const kept: Array<Entry> = []
  const store: Store = {
    name: 'meeting',
    local: true,
    get: () => Effect.succeed(Option.none()),
    put: entry =>
      Effect.gen(function* () {
        kept.push(entry)
        if (kept.length === width) yield* Deferred.succeed(met, undefined)
        yield* Deferred.await(met)

        return true
      }),
    del: () => Effect.succeed(true),
  }

  return { store, kept }
})

describe('the passes a typecheck stores', () => {
  it.effect('are written side by side, one per unit under its own key', () =>
    Effect.gen(function* () {
      const { store, kept } = yield* meetingStore(names.length)
      const outcome = yield* runTypecheck({ context: yield* fixture({ exitCode: 0, stores: [store] }) })

      assert.isTrue(outcome.ok, outcome.detail)
      assert.deepStrictEqual(
        outcome.units.map(unit => unit.unit),
        names.map(name => `@fixture/${name}`),
      )
      assert.deepStrictEqual(kept.map(entry => entry.key).sort(), outcome.units.map(unit => unit.key).sort())
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )

  it.effect('are all in the local store while an upload hangs, which costs its budget and a note but never the verdict', () =>
    Effect.gen(function* () {
      const { store: local, kept } = yield* meetingStore(names.length)
      const uploading = yield* Deferred.make<number>()
      const hanging: Store = {
        name: 'http:hanging',
        local: false,
        get: () => Effect.succeed(Option.none()),
        put: () => Effect.andThen(Deferred.succeed(uploading, kept.length), Effect.never),
        del: () => Effect.succeed(false),
      }
      const running = yield* Effect.forkScoped(runTypecheck({ context: yield* fixture({ exitCode: 0, stores: [local, hanging] }) }))
      assert.strictEqual(yield* Deferred.await(uploading), names.length, 'the local store is whole before the first upload')
      yield* TestClock.adjust('15 seconds')
      const outcome = yield* Fiber.join(running)

      assert.isTrue(outcome.ok, outcome.detail)
      assert.include(outcome.detail, '3 of 3 passes not kept in http:hanging')
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )

  it.effect('that an endpoint refuses are a note, never a red', () =>
    Effect.gen(function* () {
      const { store: local } = yield* meetingStore(names.length)
      const refusing: Store = { ...local, name: 'http:refusing', put: () => Effect.succeed(false) }
      const outcome = yield* runTypecheck({ context: yield* fixture({ exitCode: 0, stores: [local, refusing] }) })

      assert.isTrue(outcome.ok, outcome.detail)
      assert.include(outcome.detail, '3 of 3 passes not kept in http:refusing')
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )

  it.effect('are none after a red check', () =>
    Effect.gen(function* () {
      const { store, kept } = yield* meetingStore(1)
      const outcome = yield* runTypecheck({ context: yield* fixture({ exitCode: 1, stores: [store] }) })

      assert.isFalse(outcome.ok)
      assert.deepStrictEqual(kept, [])
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )
})

describe('the units that moved', () => {
  it.effect('are checked in one run that keeps no checker state', () =>
    Effect.gen(function* () {
      const { store } = yield* meetingStore(1)
      const outcome = yield* runTypecheck({ context: yield* fixture({ exitCode: 1, stores: [store] }) })

      assert.strictEqual(outcome.detail, '--include packages/a/src,packages/b/src,packages/c/src --no-cache --no-state')
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )
})
