import { assert, describe, it } from '@effect/vitest'
import { anchorExists, parseGitPatch } from '../src/index.ts'

describe('parseGitPatch file names', () => {
  it('names and anchors a file whose path has a space', () => {
    const patch = [
      'diff --git a/notes/meeting notes.md b/notes/meeting notes.md',
      'index 1111111..2222222 100644',
      '--- a/notes/meeting notes.md\t',
      '+++ b/notes/meeting notes.md\t',
      '@@ -1 +1,2 @@',
      ' agenda',
      '+decisions',
    ].join('\n')
    const [file] = parseGitPatch(patch)
    assert.strictEqual(file?.path, 'notes/meeting notes.md')
    if (file === undefined) return
    assert.isTrue(anchorExists(file, 2, 'new'))
  })
})
