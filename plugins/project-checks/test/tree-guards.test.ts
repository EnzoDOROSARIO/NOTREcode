import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { treeGuards, treeGuardsIn } from '../src/tree-guards.ts'

const repository = (path: Path.Path) => path.resolve(import.meta.dirname, '../../..')

describe('tree guards', () => {
  it('picks the declared guards out of a universe, with `*` inside one segment, and nothing else', () => {
    assert.deepStrictEqual(
      treeGuardsIn([
        'plugins/ui-kit/test/coverage.test.ts',
        'tooling/agents-md/test/agents-md.test.ts',
        'tooling/agents-md/test/nested/deeper.test.ts',
        'plugins/ui-kit/test/button.test.ts',
      ]),
      ['plugins/ui-kit/test/coverage.test.ts', 'tooling/agents-md/test/agents-md.test.ts'],
    )
  })

  /** A guard renamed or deleted would silently stop running: every name must still match a unit test file. */
  it.effect('names only unit test files that exist in this repository', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = repository(path)
      const missing: Array<string> = []
      for (const guard of treeGuards) {
        assert.isFalse(guard.endsWith('.system.test.ts'), `${guard}: a system file is not a unit guard`)
        const dir = path.dirname(guard)
        const entries = yield* fs.readDirectory(path.join(root, dir)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        const matched = treeGuardsIn(entries.map(entry => `${dir}/${entry}`)).filter(file =>
          guard.includes('*') ? file.startsWith(`${dir}/`) : file === guard,
        )
        if (matched.length === 0) missing.push(guard)
      }
      assert.deepStrictEqual([...new Set(missing)], [], 'rename the guard or drop it from plugins/project-checks/src/tree-guards.ts')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
