import { assert, describe, it } from '@effect/vitest'
import { FileChanges } from '../src/file-changes.ts'

/** One reading of either VCS's changed-file summary, shared by `vcs.show` and `workspaces.status`. */
describe('FileChanges', () => {
  it('reads jj diff --summary lines', () => {
    assert.deepStrictEqual(FileChanges.fromJjSummary('M src/app.ts\nA docs/new.md\nD old.txt\n'), [
      { path: 'src/app.ts', status: 'modified' },
      { path: 'docs/new.md', status: 'added' },
      { path: 'old.txt', status: 'deleted' },
    ])
  })

  it('reads git diff --name-status lines, a rename as old => new', () => {
    assert.deepStrictEqual(FileChanges.fromGitNameStatus('M\tsrc/app.ts\nR087\ta.ts\tb.ts\n'), [
      { path: 'src/app.ts', status: 'modified' },
      { path: 'a.ts => b.ts', status: 'renamed' },
    ])
  })
})
