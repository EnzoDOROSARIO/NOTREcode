import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { unmetRequires } from '../src/requires.ts'

const platform = NodeServices.layer

describe('plugin binary requirements', () => {
  it.effect('a directory named like a required program leaves it unmet, with the install step', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-kind-' })
        yield* fs.makeDirectory(path.join(directory, 'tool-xyz'))
        const requires = { binaries: [{ name: 'tool-xyz', why: 'it renders' }] }

        const missing = yield* unmetRequires({ plugin: 'demo', requires, directories: [directory] })
        assert.deepStrictEqual(
          missing.map(each => each.name),
          ['tool-xyz'],
        )
        assert.include(missing[0]?.fix, 'install tool-xyz')
      }).pipe(Effect.provide(platform)),
    ),
  )

  it.effect('a later PATH file and a symlink satisfy it; an absolute directory never does', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const folderOnly = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-kind-' })
        const withFile = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-kind-' })
        const withLink = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-kind-' })
        const real = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-kind-' })
        yield* fs.makeDirectory(path.join(folderOnly, 'tool-xyz'))
        yield* fs.writeFileString(path.join(withFile, 'tool-xyz'), '#!/bin/sh\n')
        const realFile = path.join(real, 'tool-xyz-real')
        yield* fs.writeFileString(realFile, '#!/bin/sh\n')
        yield* fs.symlink(realFile, path.join(withLink, 'tool-xyz'))

        const requires = { binaries: [{ name: 'tool-xyz', why: 'it renders' }] }
        assert.deepStrictEqual(yield* unmetRequires({ plugin: 'demo', requires, directories: [folderOnly, withFile] }), [])
        assert.deepStrictEqual(yield* unmetRequires({ plugin: 'demo', requires, directories: [folderOnly, withLink] }), [])

        const absoluteFolder = { binaries: [{ name: path.join(folderOnly, 'tool-xyz'), why: 'it renders' }] }
        const missing = yield* unmetRequires({ plugin: 'demo', requires: absoluteFolder, directories: [] })
        assert.deepStrictEqual(
          missing.map(each => each.name),
          [path.join(folderOnly, 'tool-xyz')],
        )
      }).pipe(Effect.provide(platform)),
    ),
  )
})
