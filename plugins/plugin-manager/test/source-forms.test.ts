import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Sources } from '../src/sources.ts'

/**
 * Every form a person types after `notre plugins add` (plans/work/marketplace-plan.md D5): a bare npm name, a scoped
 * one, a range, `github:owner/repo#ref`, a tarball URL and a local path, each read as the source it names before
 * anything is fetched.
 */
const parsed = (source: string, installed: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-source-forms-' })
    yield* fs.makeDirectory(path.join(cwd, 'local-plugin'))
    return yield* Sources.parseSource({ source, cwd, installedHint: id => Effect.succeed(installed.includes(id)) }).pipe(
      Effect.map(value => (value._tag === 'Local' ? { _tag: 'Local', path: path.relative(cwd, value.path) } : value)),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('plugins add source forms', () => {
  it.effect('a bare name, a scoped name and a range are npm packages', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* parsed('my-plugin'), { _tag: 'Npm', spec: 'my-plugin' })
      assert.deepStrictEqual(yield* parsed('@author/my-plugin'), { _tag: 'Npm', spec: '@author/my-plugin' })
      assert.deepStrictEqual(yield* parsed('my-plugin@1.2.x'), { _tag: 'Npm', spec: 'my-plugin@1.2.x' })
      assert.deepStrictEqual(yield* parsed('npm:@author/my-plugin@latest'), { _tag: 'Npm', spec: '@author/my-plugin@latest' })
    }),
  )

  it.effect('a tarball URL is packed as it is, never cloned as git', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* parsed('https://example.com/plugin.tgz'), { _tag: 'Npm', spec: 'https://example.com/plugin.tgz' })
      assert.deepStrictEqual(yield* parsed('https://r2.example.com/a/plugin-1.0.0.tar.gz'), {
        _tag: 'Npm',
        spec: 'https://r2.example.com/a/plugin-1.0.0.tar.gz',
      })
      assert.deepStrictEqual(yield* parsed('https://github.com/author/my-plugin'), { _tag: 'Git', url: 'https://github.com/author/my-plugin' })
    }),
  )

  it.effect('github: and a local path keep their meaning', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* parsed('github:author/my-plugin#v1.0.0'), {
        _tag: 'Git',
        url: 'https://github.com/author/my-plugin.git',
        ref: 'v1.0.0',
      })
      assert.deepStrictEqual(yield* parsed('./local-plugin'), { _tag: 'Local', path: 'local-plugin' })
    }),
  )

  it.effect('an installed id says so instead of fetching a package of that name, and a missing path is refused', () =>
    Effect.gen(function* () {
      const installed = yield* Effect.flip(parsed('backlog', ['backlog']))
      assert.include(installed.message, 'already installed')
      const missing = yield* Effect.flip(parsed('./nowhere'))
      assert.include(missing.message, './nowhere')
    }),
  )
})
