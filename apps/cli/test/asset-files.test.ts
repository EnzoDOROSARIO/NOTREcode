import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { readAssetFiles } from '../src/asset-files.ts'

type Files = ReadonlyArray<readonly [string, Uint8Array]>

/** A scratch asset tree the test owns: the files it writes, and the aliases it links at a target already inside it. */
const assetTree = (entries: { readonly files?: ReadonlyArray<readonly [string, string]>; readonly aliases?: ReadonlyArray<readonly [string, string]> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-asset-files-' })
    for (const [relative, contents] of entries.files ?? []) {
      const absolute = path.join(directory, relative)
      yield* fs.makeDirectory(path.dirname(absolute), { recursive: true })
      yield* fs.writeFileString(absolute, contents)
    }
    for (const [relative, target] of entries.aliases ?? []) yield* fs.symlink(path.join(directory, target), path.join(directory, relative))
    return directory
  })

/** The keys in the order the map carries them, and one key's contents decoded. */
const keys = (files: Files) => files.map(([key]) => key)
const contents = (files: Files) => Object.fromEntries(files.map(([key, bytes]) => [key, new TextDecoder().decode(bytes)]))

describe('the files an asset build embeds', () => {
  it.effect('carries the regular files of the tree, never an alias inside it', () =>
    Effect.gen(function* () {
      const directory = yield* assetTree({
        files: [
          ['a.txt', 'a'],
          ['nested/b.txt', 'nested b'],
        ],
        // A harmless alias naming a file the tree already has: the map carries `a.txt` once, never the link.
        aliases: [['alias.txt', 'a.txt']],
      })
      const files = yield* readAssetFiles({ directory })
      assert.deepStrictEqual(keys(files), ['/a.txt', '/nested/b.txt'])
      assert.deepStrictEqual(contents(files), { '/a.txt': 'a', '/nested/b.txt': 'nested b' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
