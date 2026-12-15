/**
 * A ```diff or ```patch fence as rows by role, for the Markdown renderer. Ported from DSH's
 * `@deepseek-ai/dsh-client-ui-primitives` `src/markdown/diff-fence.ts` (MIT, © 2026 DeepSeek): the hunk header's line
 * counts end a hunk, so a `---` / `+++` after it is a file header again, in a concatenated `git diff` and in `diff -u`
 * output alike. Each row keeps its line as written, so the fence's text is the patch byte for byte.
 */

type DiffRowKind = 'add' | 'del' | 'context' | 'hunk' | 'meta'

interface DiffRow {
  readonly kind: DiffRowKind
  readonly text: string
}

const diffLanguages = new Set(['diff', 'patch'])

/** File-level lines a unified diff carries above and between hunks. */
const metaPrefixes = [
  'diff --git ',
  'index ',
  'old mode ',
  'new mode ',
  'new file mode ',
  'deleted file mode ',
  'similarity index ',
  'dissimilarity index ',
  'rename from ',
  'rename to ',
  'copy from ',
  'copy to ',
  'Binary files ',
  'GIT binary patch',
  '\\ No newline',
]

const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u

const rowsOf = (code: string): ReadonlyArray<DiffRow> => {
  const rows: Array<DiffRow> = []
  // Lines the hunk header says remain on each side; `undefined` outside a hunk or after a malformed header.
  let left: { old: number; new: number } | undefined
  let inHunk = false
  for (const text of code.split('\n')) {
    if (text.startsWith('diff --git ')) {
      inHunk = false
      left = undefined
      rows.push({ kind: 'meta', text })
      continue
    }
    if (text.startsWith('@@')) {
      const header = hunkHeader.exec(text)
      inHunk = true
      left = header === null ? undefined : { old: header[1] === undefined ? 1 : Number(header[1]), new: header[2] === undefined ? 1 : Number(header[2]) }
      rows.push({ kind: 'hunk', text })
      continue
    }
    if ((!inHunk && (text.startsWith('--- ') || text.startsWith('+++ '))) || metaPrefixes.some(prefix => text.startsWith(prefix))) {
      rows.push({ kind: 'meta', text })
      continue
    }
    const kind: DiffRowKind = text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'context'
    if (left !== undefined) {
      if (kind !== 'add') left.old -= 1
      if (kind !== 'del') left.new -= 1
      if (left.old <= 0 && left.new <= 0) inHunk = false
    }
    rows.push({ kind, text })
  }
  return rows
}

export class DiffFence {
  /** Whether a fence's language draws as diff rows: `diff` or `patch`, in any case. */
  static readonly is = (language: string): boolean => diffLanguages.has(language.toLowerCase())
  static readonly rows = rowsOf
}
