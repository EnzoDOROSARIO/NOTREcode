import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SystemReach } from '../system-reach.ts'

const reachOf = (sources: Readonly<Record<string, string>>, changed: ReadonlyArray<string>) =>
  SystemReach.of({ files: new Set(Object.keys(sources)), changed, text: file => Effect.succeed(sources[file] ?? '') })

describe('the system files a change reaches', () => {
  it.effect('a module behind a file the test hands to a child reaches the test', () =>
    Effect.gen(function* () {
      const removal = 'tooling/leaks/test/removal.system.test.ts'
      const reached = yield* reachOf(
        {
          [removal]: "const setup = path.join(install, 'tooling/leaks/global.ts')",
          'tooling/leaks/global.ts': "import { Effect } from 'effect'\nimport { RunRoot } from './run-root.ts'",
          'tooling/leaks/run-root.ts': "export const prefix = 'mtr-'",
          'tooling/leaks/unused.ts': '',
        },
        ['tooling/leaks/run-root.ts', 'tooling/leaks/unused.ts'],
      )
      assert.deepStrictEqual(reached, [{ changed: 'tooling/leaks/run-root.ts', files: [removal], direct: [] }])
    }),
  )

  it.effect('follows imports, re-exports, lazy imports and cycles, and stops at types and comments', () =>
    Effect.gen(function* () {
      const sources = {
        'plugins/a/test/a.system.test.ts': "import {\n  one,\n  two,\n} from '../src/one.ts'\n// see `plugins/a/src/told.ts`\nimport '../../b/src/other.ts'",
        'plugins/a/src/one.ts': "export * from './two.ts'\nimport type { T } from './types.ts'\nconst lazy = () => import('./lazy.ts')",
        'plugins/a/src/two.ts': "import { one } from './one.ts'",
        'plugins/a/src/lazy.ts': "import './effect-only.ts'",
        'plugins/a/src/effect-only.ts': '',
        'plugins/a/src/types.ts': '',
        'plugins/a/src/told.ts': '',
        'plugins/b/src/other.ts': '',
      }
      const reached = yield* reachOf(sources, Object.keys(sources))
      assert.deepStrictEqual(reached.map(entry => entry.changed).sort(), [
        'plugins/a/src/effect-only.ts',
        'plugins/a/src/lazy.ts',
        'plugins/a/src/one.ts',
        'plugins/a/src/two.ts',
        'plugins/b/src/other.ts',
      ])
    }),
  )

  it.effect('a file of another package a system file names in a string reaches it, and so does what that file imports', () =>
    Effect.gen(function* () {
      const hint = 'packages/a/test/hint.system.test.ts'
      const reached = yield* reachOf(
        {
          [hint]: "fs.copyFile(path.join(import.meta.dirname, '../../b/test/fixtures/fake.sh'), wrapper)\nrun('packages/b/src/child.ts')",
          'packages/b/test/fixtures/fake.sh': 'exit 1',
          'packages/b/src/child.ts': "import './deeper.ts'",
          'packages/b/src/deeper.ts': '',
        },
        ['packages/b/test/fixtures/fake.sh', 'packages/b/src/child.ts', 'packages/b/src/deeper.ts'],
      )
      assert.deepStrictEqual(reached, [
        { changed: 'packages/b/src/child.ts', files: [hint], direct: [hint] },
        { changed: 'packages/b/test/fixtures/fake.sh', files: [hint], direct: [hint] },
        { changed: 'packages/b/src/deeper.ts', files: [hint], direct: [] },
      ])
    }),
  )

  it.effect('an import by package name reaches the module that package exports there, a type import does not (landing 3947)', () =>
    Effect.gen(function* () {
      const byName = 'plugins/b/test/by-name.system.test.ts'
      const reached = yield* reachOf(
        {
          'plugins/a/package.json': JSON.stringify({
            name: '@x/a',
            exports: { '.': './src/index.ts', './contracts': { types: './src/contracts.ts', default: './src/contracts.ts' } },
          }),
          'plugins/broken/package.json': '{',
          [byName]: "import { one } from '@x/a/contracts'\nimport {\n  two,\n} from '@x/a'\nimport { gone } from '@x/a/gone'",
          'plugins/b/test/typed.system.test.ts': "import type { One } from '@x/a/contracts'",
          'plugins/a/src/index.ts': "export * from './deep.ts'",
          'plugins/a/src/contracts.ts': '',
          'plugins/a/src/deep.ts': '',
        },
        ['plugins/a/src/index.ts', 'plugins/a/src/contracts.ts', 'plugins/a/src/deep.ts'],
      )
      assert.deepStrictEqual(reached, [
        { changed: 'plugins/a/src/contracts.ts', files: [], direct: [byName] },
        { changed: 'plugins/a/src/index.ts', files: [], direct: [byName] },
      ])
    }),
  )

  it('runs every file that imports a change itself, and the others only when they are few', () => {
    const files = (count: number) => Array.from({ length: count }, (_, index) => `plugins/a/test/${String(index)}.system.test.ts`)
    const other = 'plugins/b/test/names.system.test.ts'
    const split = SystemReach.split(
      [
        { changed: 'plugins/a/src/near.ts', files: files(3), direct: [other] },
        { changed: 'plugins/a/src/wide.ts', files: files(6), direct: files(5) },
        { changed: 'plugins/a/src/far.ts', files: files(8), direct: [] },
      ],
      new Set(files(1)),
    )
    assert.deepStrictEqual(split.run, [...files(5).slice(1), other])
    assert.deepStrictEqual(split.left, [
      'plugins/a/src/wide.ts: 1 system file(s) lead to it only through other files, not run',
      'plugins/a/src/far.ts: 8 system file(s) lead to it only through other files, not run',
    ])
    assert.deepStrictEqual(split.through, files(8).slice(5), 'a file another change runs is not counted as left')
    assert.strictEqual(SystemReach.note(split), '; 3 system file(s) that lead to the change only through other files not run (system.reach.log)')
    assert.strictEqual(SystemReach.note({ through: [] }), '')
  })
})
