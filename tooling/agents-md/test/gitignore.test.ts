import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { checkLinks } from '../agents-md.ts'
import { isIgnored } from '../gitignore.ts'

const rules = [
  { base: 'verification', pattern: 'results/' },
  { base: '', pattern: 'node_modules/' },
  { base: '', pattern: '*.db' },
  { base: 'docs/site', pattern: 'src/content/docs/' },
]

describe('gitignore matching', () => {
  it('a directory-only rule matches an ancestor, an extension rule any basename, and a base only its own subtree', () => {
    const ignored = (path: string, directory = false) => isIgnored({ rules, path, directory })
    assert.isTrue(ignored('verification/results/2026.md'))
    assert.isTrue(ignored('verification/results', true))
    assert.isTrue(ignored('node_modules/effect/dist/Schema.d.ts'))
    assert.isTrue(ignored('plugins/x/node_modules/a.js'))
    assert.isTrue(ignored('a/b/x.db'))
    assert.isTrue(ignored('docs/site/src/content/docs/a.md'))
    assert.isFalse(ignored('verification/results.md'))
    assert.isFalse(ignored('verification/README.md'))
    assert.isFalse(ignored('x.dbx'))
    assert.isFalse(ignored('docs/src/content/docs/a.md'))
    assert.isFalse(ignored('verification/results'))
  })
})

describe('link check against gitignored paths', () => {
  it.effect('a link into a gitignored path that exists here is dead: ignored-file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const write = (file: string, text: string) =>
        Effect.flatMap(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), () => fs.writeFileString(path.join(root, file), text))
      const files = ['plans/a.md', 'plans/b.md']
      yield* write('verification/.gitignore', 'results/\n')
      yield* write('verification/results/run.md', '# Run\n')
      yield* write('plans/b.md', '# Plan B\n')
      yield* write('plans/a.md', '# Plan A\n\nSee [run](../verification/results/run.md) and [ok](b.md).\n')

      const ignored = yield* checkLinks({ root, files })
      assert.deepStrictEqual(ignored.dead, [{ file: 'plans/a.md', target: '../verification/results/run.md', reason: 'ignored-file' }])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
