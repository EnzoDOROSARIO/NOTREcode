import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { readAssetFiles } from '../src/asset-files.ts'

type Files = ReadonlyArray<readonly [string, Uint8Array]>

/** A scratch asset tree the test owns: the files it writes, and the aliases it links at a target already inside it. */
const assetTree = (entries: {
  readonly files?: ReadonlyArray<readonly [string, string | Uint8Array]>
  readonly aliases?: ReadonlyArray<readonly [string, string]>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-asset-files-' })
    for (const [relative, contents] of entries.files ?? []) {
      const absolute = path.join(directory, relative)
      yield* fs.makeDirectory(path.dirname(absolute), { recursive: true })
      if (typeof contents === 'string') yield* fs.writeFileString(absolute, contents)
      else yield* fs.writeFile(absolute, contents)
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

  it.effect('does not descend a link to a directory', () =>
    Effect.gen(function* () {
      const directory = yield* assetTree({ files: [['real/inside.txt', 'in']], aliases: [['linked', 'real']] })
      // The link names a directory, but it is not one: walking it would carry `real/inside.txt` twice.
      assert.deepStrictEqual(keys(yield* readAssetFiles({ directory })), ['/real/inside.txt'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('sorts by the whole key, not by the order the walk discovers it', () =>
    Effect.gen(function* () {
      // `.` sorts before `/`, so `a.txt` sorts before `a/1.txt` while the walk finds `a/1.txt` first: the map must not
      // depend on the read-directory order, or two builds of one tree write different maps.
      const directory = yield* assetTree({
        files: [
          ['a/1.txt', '1'],
          ['a.txt', 'a'],
          ['a/0.txt', '0'],
        ],
      })
      assert.deepStrictEqual(keys(yield* readAssetFiles({ directory })), ['/a.txt', '/a/0.txt', '/a/1.txt'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('answers an empty map for a tree with no files', () =>
    Effect.gen(function* () {
      const directory = yield* assetTree({})
      assert.deepStrictEqual(yield* readAssetFiles({ directory }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('carries each file byte for byte, and reads one tree the same way twice', () =>
    Effect.gen(function* () {
      const blob = new Uint8Array([0, 255, 128, 10, 0])
      const directory = yield* assetTree({
        files: [
          ['blob.bin', blob],
          ['empty.txt', ''],
        ],
      })
      const first = yield* readAssetFiles({ directory })
      assert.deepStrictEqual(
        first.map(([, bytes]) => new Uint8Array(bytes)),
        [blob, new Uint8Array()],
      )
      assert.deepStrictEqual(yield* readAssetFiles({ directory }), first)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
