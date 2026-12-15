import { assert, describe, it } from '@effect/vitest'
import { AnchoredPaths } from '../src/ui/anchored-paths.ts'

/** The files an anchored answer is asked about at its revision: what its links and code spans open, as the page draws them. */
describe('AnchoredPaths', () => {
  it('reads the workspace paths an answer links or puts in a code span, relative to the repository and once each', () => {
    const text = [
      'Changed [add](./src/add.ts:42) and `src/add.ts#L3`, see `docs/x.md`.',
      'Not files: `runs.list`, `jj:kxqpmzvw`, [site](https://example.com/a.ts), `/tmp/out.log`, [up](../other/a.ts).',
    ].join('\n')
    assert.deepStrictEqual(AnchoredPaths.pathsOf(text), ['src/add.ts', 'docs/x.md'])
  })

  it('leaves an absolute path, a home path and one above the workspace to open the current file', () => {
    assert.deepStrictEqual(['/tmp/a.ts', '~/a.ts', '../a.ts', './a.ts', 'a/b.ts'].map(AnchoredPaths.repoPath), [
      undefined,
      undefined,
      undefined,
      'a.ts',
      'a/b.ts',
    ])
  })
})
