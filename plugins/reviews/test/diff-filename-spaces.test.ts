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

  it('decodes a git-quoted non-ASCII path', () => {
    const patch = [
      'diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"',
      'index 1111111..2222222 100644',
      '--- "a/caf\\303\\251.md"',
      '+++ "b/caf\\303\\251.md"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n')
    const [file] = parseGitPatch(patch)
    assert.strictEqual(file?.path, 'café.md')
    assert.strictEqual(file?.oldPath, null)
  })

  it('keeps the old name of a file deleted with a /dev/null marker', () => {
    const patch = [
      'diff --git a/old notes.md b/old notes.md',
      'deleted file mode 100644',
      '--- a/old notes.md\t',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
    ].join('\n')
    const [file] = parseGitPatch(patch)
    assert.strictEqual(file?.path, 'old notes.md')
    assert.strictEqual(file?.status, 'deleted')
  })
})
