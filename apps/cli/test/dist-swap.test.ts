import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { publishDist } from '../dist-swap.ts'

const listChunks = (fs: FileSystem.FileSystem, dir: string) => Effect.map(fs.readDirectory(dir), names => names.filter(name => name.endsWith('.mjs')).sort())

const writeBuild = (fs: FileSystem.FileSystem, path: Path.Path, dir: string, chunks: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(dir, 'chunks'), { recursive: true })
    yield* fs.writeFileString(path.join(dir, 'notre.mjs'), 'export {}\n')
    yield* Effect.forEach(chunks, chunk => fs.writeFileString(path.join(dir, 'chunks', chunk), `// ${chunk}\n`), { discard: true })
  })

// daily-drive 2026-12-06 P2: `notre-update` rebuilt dist/ under a running `notre serve`, whose next lazy import answered
// HTTP 500 "Cannot find module …/dist/chunks/src-ChADMkyq.mjs" until a restart.
describe('publishing a CLI build over the one a running process loaded', () => {
  it.effect('keeps the previous build’s chunks importable after the swap, for one generation, and leaves no staging behind', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const dist = path.join(root, 'dist')
      const stage = `${dist}.next`

      yield* writeBuild(fs, path, stage, ['plugin-AAA.mjs', 'src-OLD.mjs'])
      yield* publishDist({ stage, dist })
      assert.deepStrictEqual(yield* listChunks(fs, path.join(dist, 'chunks')), ['plugin-AAA.mjs', 'src-OLD.mjs'], 'a first build publishes as is')

      yield* writeBuild(fs, path, stage, ['plugin-AAA.mjs', 'src-NEW.mjs'])
      yield* publishDist({ stage, dist })
      assert.deepStrictEqual(
        yield* listChunks(fs, path.join(dist, 'chunks')),
        ['plugin-AAA.mjs', 'src-NEW.mjs', 'src-OLD.mjs'],
        'a process started on the previous build still finds the chunk it has not imported yet',
      )

      yield* writeBuild(fs, path, stage, ['plugin-BBB.mjs', 'src-NEWER.mjs'])
      yield* publishDist({ stage, dist })
      assert.deepStrictEqual(
        yield* listChunks(fs, path.join(dist, 'chunks')),
        ['plugin-AAA.mjs', 'plugin-BBB.mjs', 'src-NEW.mjs', 'src-NEWER.mjs'],
        'only the build just replaced is carried: chunks two builds old are dropped',
      )
      assert.isFalse(yield* fs.exists(stage), 'the staging directory became dist')
      assert.deepStrictEqual((yield* fs.readDirectory(root)).sort(), ['dist'], 'no previous dist is left beside it')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
