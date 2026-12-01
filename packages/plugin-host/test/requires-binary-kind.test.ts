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
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-requires-kind-' })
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
})
