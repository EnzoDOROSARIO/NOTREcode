import { assert, describe, it } from '@effect/vitest'
import type { FileChange } from '../src/contracts.ts'
import { diffFiles } from '../src/patch.ts'

const changes = (...paths: ReadonlyArray<string>): ReadonlyArray<FileChange> => paths.map(path => ({ path, change: 'modified' as const }))

/** Each file's counts as `[path, additions, deletions]`, so a dropped file reads as null counts rather than absent. */
const counted = (patch: string, ...paths: ReadonlyArray<string>) => diffFiles(changes(...paths), patch).map(file => [file.path, file.additions, file.deletions])

describe('diffFiles over hunk lines that look like file markers', () => {
  it('counts hunk lines that look like file markers', () => {
    // The payloads are `-- old` (removed) and `++ new` (added): one line each, not a file header pair.
    const patch = 'diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n--- old\n+++ new\n'
    assert.deepStrictEqual(counted(patch, 'notes.md'), [['notes.md', 1, 1]])
  })

  it('counts an added "++" line in a new file', () => {
    // `+++ plus` is the payload `++ plus` added once, after the hunk header that only the new side carries.
    const patch = 'diff --git a/new.md b/new.md\nnew file mode 100644\n--- /dev/null\n+++ b/new.md\n@@ -0,0 +1,2 @@\n+++ plus\n+plain\n'
    assert.deepStrictEqual(counted(patch, 'new.md'), [['new.md', 2, 0]])
  })
})

describe('diffFiles over a multi-hunk section', () => {
  it('counts two hunks and a clipped section', () => {
    // Two hunks in one section: every payload line counts, and the second `@@` header does not.
    const twoHunks = 'diff --git a/two.md b/two.md\n--- a/two.md\n+++ b/two.md\n@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n--- x\n+y\n'
    assert.deepStrictEqual(counted(twoHunks, 'two.md'), [['two.md', 2, 2]])
    // A runner clipped the file after its metadata: it has no hunk, so neither a `+++ b/` nor a `--- a/` payload.
    const clipped = 'diff --git a/cut.md b/cut.md\n--- a/cut.md\n+++ b/cut.md\n'
    assert.deepStrictEqual(counted(clipped, 'cut.md'), [['cut.md', 0, 0]])
  })
})
