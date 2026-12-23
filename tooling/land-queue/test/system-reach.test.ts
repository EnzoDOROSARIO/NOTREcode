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

  it('runs the few that lead to a change, never the line own files twice, and names the many it leaves', () => {
    const files = (count: number) => Array.from({ length: count }, (_, index) => `plugins/a/test/${String(index)}.system.test.ts`)
    const split = SystemReach.split(
      [
        { changed: 'plugins/a/src/near.ts', files: files(3), direct: [] },
        { changed: 'plugins/a/src/wide.ts', files: files(4), direct: files(4) },
        { changed: 'plugins/a/src/named.ts', files: [...files(4), 'plugins/b/test/names.system.test.ts'], direct: ['plugins/b/test/names.system.test.ts'] },
      ],
      new Set(files(1)),
    )
    assert.deepStrictEqual(split.run, [...files(3).slice(1), 'plugins/b/test/names.system.test.ts'])
    assert.deepStrictEqual(split.left, [
      "plugins/a/src/wide.ts: 4 system files lead to it, left to main's system run",
      "plugins/a/src/named.ts: 4 system files lead to it, left to main's system run",
    ])
  })
})
