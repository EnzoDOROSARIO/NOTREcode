import { assert, describe, it } from '@effect/vitest'
import type { CheckDefinition } from '../src/contracts.ts'
import { selectChecks } from '../src/paths.ts'

/**
 * Which checks a changed-path set requires. The map is opt-in per check, matched on whole path segments and never with
 * globs, and a changed set the caller does not have means every check runs.
 */

const check = (id: string, paths?: ReadonlyArray<string>): CheckDefinition => {
  const definition: CheckDefinition = { id, command: '/bin/sh', args: ['-c', 'exit 0'] }
  return paths === undefined ? definition : { ...definition, paths: [...paths] }
}

const ids = (checks: ReadonlyArray<CheckDefinition>) => checks.map(current => current.id)

describe('check selection by changed paths', () => {
  it('runs every check when the changed set is empty: no map means no narrowing', () => {
    const declared = [check('unscoped'), check('pkg', ['pkg'])]
    assert.deepStrictEqual(ids(selectChecks({ changedPaths: undefined, declared }).selected), ['unscoped', 'pkg'])
    assert.deepStrictEqual(ids(selectChecks({ changedPaths: [], declared }).selected), ['unscoped', 'pkg'])
    assert.deepStrictEqual(selectChecks({ changedPaths: [], declared }).skipped, [])
  })

  it('runs the scoped check a changed path touches, and the unscoped one beside it', () => {
    const declared = [check('unscoped'), check('pkg', ['pkg']), check('docs', ['docs'])]
    const { selected, skipped } = selectChecks({ changedPaths: ['pkg/src/a.ts'], declared })
    assert.deepStrictEqual(ids(selected), ['unscoped', 'pkg'])
    assert.deepStrictEqual(ids(skipped), ['docs'])
  })

  it('runs only the unscoped check when nothing matches, and reports the rest as skipped', () => {
    const declared = [check('unscoped'), check('pkg', ['pkg'])]
    const { selected, skipped } = selectChecks({ changedPaths: ['docs/x.md'], declared })
    assert.deepStrictEqual(ids(selected), ['unscoped'])
    assert.deepStrictEqual(ids(skipped), ['pkg'], 'a skipped check is named, never silently dropped')
  })

  it('matches whole segments, so pkg does not cover pkg-other', () => {
    const declared = [check('pkg', ['pkg'])]
    assert.deepStrictEqual(selectChecks({ changedPaths: ['pkg-other/a.ts'], declared }).selected, [])
    assert.deepStrictEqual(ids(selectChecks({ changedPaths: ['pkg/a.ts'], declared }).selected), ['pkg'])
    assert.deepStrictEqual(ids(selectChecks({ changedPaths: ['pkg'], declared }).selected), ['pkg'])
  })
})
