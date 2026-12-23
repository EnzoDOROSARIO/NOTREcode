import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { assetBuildsFile, OldAssets } from '../src/old-assets.ts'

/** A build directory with `files` under `assets/`, and how a build writes and what is there afterwards. */
const scratchBuild = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const outDir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-old-assets-' })
    yield* fs.makeDirectory(path.join(outDir, 'assets'))
    const write = (names: ReadonlyArray<string>) =>
      Effect.forEach(names, name => fs.writeFileString(path.join(outDir, 'assets', name), name), { discard: true })
    yield* write(files)
    /** One watch build: its files are written, then it prunes. The page and the view table sit outside `assets/`. */
    const built = (prune: (written: ReadonlyArray<string>) => Effect.Effect<void>, names: ReadonlyArray<string>) =>
      Effect.andThen(write(names), prune(['index.html', 'views/manifest.json', ...names.map(name => `assets/${name}`)]))
    const assets = Effect.map(fs.readDirectory(path.join(outDir, 'assets')), names => names.toSorted())

    return { outDir, write, built, assets }
  })

/**
 * `run/web/assets` only grew under `notre serve --hot` (733 to 2791 files, breaker round 5): a watch build never empties
 * its directory, so that an open page still loads the build it was drawn from.
 */
describe('the files earlier hot builds left', () => {
  // Planted fault: delete whatever the last build did not write, and `page-1` goes with the build an open page still draws.
  it.effect('a file goes once none of the last builds held it, and one a kept build shares stays', () =>
    Effect.gen(function* () {
      const { outDir, built, assets } = yield* scratchBuild(['start.js'])
      const prune = yield* OldAssets.track({ outDir, keep: 2 })
      yield* built(prune, ['shared.js', 'page-1.js'])
      assert.deepStrictEqual(yield* assets, ['page-1.js', 'shared.js', 'start.js'], 'the build before this server is one of the last two')
      yield* built(prune, ['shared.js', 'page-2.js'])
      assert.deepStrictEqual(yield* assets, ['page-1.js', 'page-2.js', 'shared.js'])
      yield* built(prune, ['shared.js', 'page-3.js'])
      assert.deepStrictEqual(yield* assets, ['page-2.js', 'page-3.js', 'shared.js'], 'the file every build holds is as old as the last of them')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: keep the count in memory only, and the second server still holds `page-1` after its build.
  it.effect('the count goes on in the next server, which a core save starts', () =>
    Effect.gen(function* () {
      const { outDir, built, assets } = yield* scratchBuild([])
      yield* built(yield* OldAssets.track({ outDir, keep: 2 }), ['page-1.js'])
      yield* built(yield* OldAssets.track({ outDir, keep: 2 }), ['page-2.js'])
      yield* built(yield* OldAssets.track({ outDir, keep: 2 }), ['page-3.js'])
      assert.deepStrictEqual(yield* assets, ['page-2.js', 'page-3.js'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Planted fault: list the directory at each prune and delete every name the record lacks, and `other.js` goes.
  it.effect('a file another build wrote meanwhile is never deleted, and an unreadable record starts over', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { outDir, write, built, assets } = yield* scratchBuild(['start.js'])
      yield* fs.writeFileString(path.join(outDir, assetBuildsFile), 'not a record')
      const prune = yield* OldAssets.track({ outDir, keep: 1 })
      yield* write(['other.js'])
      yield* built(prune, ['page-1.js'])
      yield* built(prune, ['page-2.js'])
      assert.deepStrictEqual(yield* assets, ['other.js', 'page-2.js'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
