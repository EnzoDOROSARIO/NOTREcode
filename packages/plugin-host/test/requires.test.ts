import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { PluginRequires, PluginRequiresUnmet, refuseUnmetRequires, RequiredBinary, RequiredPackage, unmetRequires } from '../src/requires.ts'

const platform = NodeServices.layer

const decodeFixture = (input: unknown) => Schema.decodeUnknownEffect(PluginRequires)(input)

describe('plugin requirements', () => {
  it.effect('refuses a plugin whose binary is not on the PATH it is given, naming the install step and the why', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-' })
        const requires = { binaries: [{ name: 'nope-xyz', version: '^2.1', why: 'it transcodes audio' }] }

        const missing = yield* unmetRequires({ plugin: 'demo', requires, directories: [directory] })
        assert.deepStrictEqual(
          missing.map(each => each.kind),
          ['binary'],
        )
        assert.strictEqual(missing[0]?.name, 'nope-xyz')
        assert.include(missing[0]?.fix, 'install nope-xyz')
        assert.include(missing[0]?.fix, '^2.1', 'the install step names the version the plugin was written against')
        assert.include(missing[0]?.fix, 'it transcodes audio', 'the why travels with the fix, so a user knows what breaks without it')

        const refusal = yield* Effect.flip(refuseUnmetRequires({ plugin: 'demo', requires, directories: [directory] }))
        assert.isTrue(refusal instanceof PluginRequiresUnmet)
        assert.strictEqual(refusal._tag, 'PluginRequiresUnmet')
        assert.include(refusal.message, 'nope-xyz')
        assert.include(refusal.hint, 'install nope-xyz')
        assert.include(refusal.hint, 'transcodes audio')
      }).pipe(Effect.provide(platform)),
    ),
  )

  it.effect('accepts a binary found in one of the search directories, and one named by absolute path', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-' })
        const elsewhere = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-' })
        yield* fs.writeFileString(path.join(directory, 'present-xyz'), '#!/bin/sh\n')
        const absolute = path.join(elsewhere, 'absolute-xyz')
        yield* fs.writeFileString(absolute, '#!/bin/sh\n')

        const requires = {
          binaries: [
            { name: 'present-xyz', why: 'it renders previews' },
            { name: absolute, why: 'it is shipped by the user, not on the PATH' },
          ],
        }
        assert.deepStrictEqual(yield* unmetRequires({ plugin: 'demo', requires, directories: [elsewhere, directory] }), [])
        const refusal = yield* refuseUnmetRequires({ plugin: 'demo', requires, directories: [directory] })
        assert.isUndefined(refusal)
      }).pipe(Effect.provide(platform)),
    ),
  )

  it.effect('refuses a package no root provides and accepts one a root has installed', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-requires-root-' })
        yield* fs.makeDirectory(path.join(root, 'node_modules', 'sharp'), { recursive: true })
        yield* fs.writeFileString(path.join(root, 'node_modules', 'sharp', 'package.json'), '{"name":"sharp","version":"0.33.5"}')
        const requires = {
          packages: [
            { name: 'sharp', version: '^0.33', why: 'it resizes the thumbnails' },
            { name: 'left-pad', why: 'it pads the report' },
          ],
        }

        const missing = yield* unmetRequires({ plugin: 'demo', requires, directories: [], packageRoots: [root] })
        assert.deepStrictEqual(
          missing.map(each => `${each.kind}:${each.name}`),
          ['package:left-pad'],
        )
        assert.include(missing[0]?.fix, 'pnpm add left-pad')
        assert.include(missing[0]?.fix, 'it pads the report')

        const met = { packages: [{ name: 'sharp', version: '^0.33', why: 'it resizes the thumbnails' }] }
        assert.deepStrictEqual(yield* unmetRequires({ plugin: 'demo', requires: met, directories: [], packageRoots: [root] }), [])
        assert.deepStrictEqual(
          yield* unmetRequires({ plugin: 'demo', requires: met, directories: [], packageRoots: [] }),
          [
            {
              kind: 'package',
              name: 'sharp',
              version: '^0.33',
              why: 'it resizes the thumbnails',
              fix: 'install it where the plugin resolves its imports: pnpm add sharp ^0.33; needed because it resizes the thumbnails',
            },
          ],
          'the same package declared against a root that does not have it is unmet, with the whole record',
        )
      }).pipe(Effect.provide(platform)),
    ),
  )

  it.effect('a plugin that declares nothing needs nothing, and the gate never downloads or installs anything', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* unmetRequires({ plugin: 'demo', requires: {}, directories: ['/nonexistent'] }), [])
      assert.isUndefined(yield* refuseUnmetRequires({ plugin: 'demo', requires: {}, directories: [] }))
    }).pipe(Effect.provide(platform)),
  )

  it.effect('every requirement says why, and a version is optional', () =>
    Effect.gen(function* () {
      const decoded = yield* decodeFixture({
        binaries: [{ name: 'ffmpeg', why: 'it encodes the clip' }],
        packages: [{ name: 'sharp', why: 'it resizes', version: '^0.33' }],
      })
      assert.deepStrictEqual(decoded, {
        binaries: [{ name: 'ffmpeg', why: 'it encodes the clip' }],
        packages: [{ name: 'sharp', why: 'it resizes', version: '^0.33' }],
      })
      assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(RequiredBinary)({ name: 'ffmpeg', why: 'it encodes the clip' }), {
        name: 'ffmpeg',
        why: 'it encodes the clip',
      })
      assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(RequiredPackage)({ name: 'sharp', version: '^0.33', why: 'it resizes' }), {
        name: 'sharp',
        version: '^0.33',
        why: 'it resizes',
      })
      for (const input of [{ binaries: [{ name: 'ffmpeg' }] }, { packages: [{ name: 'sharp', why: '' }] }, { binaries: [{ name: '', why: 'empty name' }] }])
        assert.strictEqual((yield* Effect.flip(decodeFixture(input)))._tag, 'SchemaError', `${JSON.stringify(input)} is refused when the manifest is read`)
    }),
  )
})
