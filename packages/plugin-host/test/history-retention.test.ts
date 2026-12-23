import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { makePluginHistory } from '../src/history.ts'

describe('plugin history retention', () => {
  it.live('keeps the newest entries, the active one and every refusing entry; blobs only they use are removed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const directory = path.join(root, 'plugins')
      const history = yield* makePluginHistory({ root: path.join(root, 'history'), sources: [{ name: 'installation', directory }], limit: 3 })
      const version = (n: number) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(directory, 'a.plugin.ts'), `export const version = ${n}`)
          return yield* history.snapshot
        })
      const first = yield* version(1)
      yield* history.commit({ append: { manifest: first.manifest, files: first.files, status: 'active' } })
      const condemned = yield* version(2)
      yield* history.commit({ append: { manifest: condemned.manifest, files: condemned.files, status: 'reverted', refused: condemned.files } })
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each commit appends after the previous one
      for (const n of [3, 4, 5, 6, 7]) {
        const snapshot = yield* version(n)
        yield* history.commit({ append: { manifest: snapshot.manifest, files: snapshot.files, status: 'good' } })
      }
      const entries = yield* history.read
      assert.deepStrictEqual(
        entries.map(entry => entry.id),
        [1, 2, 5, 6, 7],
      )
      const blobs = new Set(yield* fs.readDirectory(path.join(root, 'history', 'blobs')))
      const kept = new Set(entries.flatMap(entry => Object.values(entry.files)))
      assert.deepStrictEqual(blobs, kept)
      assert.strictEqual(blobs.size, 5)
      // The condemned content is still refused.
      assert.isTrue((yield* history.refusals).get('installation/a.plugin.ts')?.has(Object.values(condemned.files)[0] ?? '') ?? false)
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto))),
  )

  it.live('two processes on one home commit at the same time, and neither takes the file the other is writing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const options = { root: path.join(root, 'history'), sources: [{ name: 'installation', directory: path.join(root, 'plugins') }] }
      // A server and a `notre plugins install` beside it: each has its own store and its own reload lock.
      const stores = yield* Effect.all([makePluginHistory(options), makePluginHistory(options)])
      const { manifest, files } = yield* stores[0].snapshot
      yield* Effect.forEach(
        Array.from({ length: 20 }),
        () => Effect.forEach(stores, store => store.commit({ append: { manifest, files, status: 'good' } }), { concurrency: 'unbounded' }),
        { discard: true },
      )
      assert.isNotEmpty(yield* stores[1].read)
      assert.deepStrictEqual((yield* fs.readDirectory(options.root)).sort(), ['blobs', 'history.json'])
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Digest.layerWebCrypto))),
  )
})
