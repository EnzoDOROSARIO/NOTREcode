import type { DiffFile, DiffHunk, DiffLine } from './contracts.ts'

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

const stripPrefix = (value: string) => (value.startsWith('a/') || value.startsWith('b/') ? value.slice(2) : value)

interface Draft {
  path: string
  oldPath: string | null
  status: DiffFile['status']
  binary: boolean
  hunks: Array<DiffHunk>
}

const finish = (draft: Draft): DiffFile => {
  const lines = draft.hunks.flatMap(hunk => hunk.lines)
  return {
    path: draft.path,
    oldPath: draft.status === 'renamed' ? draft.oldPath : null,
    status: draft.status,
    additions: lines.filter(line => line.kind === 'add').length,
    deletions: lines.filter(line => line.kind === 'delete').length,
    binary: draft.binary,
    hunks: draft.hunks,
  }
}

/** Parses a `--git` patch (what `jj diff --git` and `git diff` print) into files, hunks and numbered lines. */
export const parseGitPatch = (patch: string): ReadonlyArray<DiffFile> => {
  const files: Array<DiffFile> = []
  let current: Draft | undefined
  let hunk: { header: DiffHunk; lines: Array<DiffLine>; oldLine: number; newLine: number } | undefined
  const closeHunk = () => {
    if (current !== undefined && hunk !== undefined) current.hunks.push({ ...hunk.header, lines: hunk.lines })
    hunk = undefined
  }
  const closeFile = () => {
    closeHunk()
    if (current !== undefined) files.push(finish(current))
    current = undefined
  }
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      closeFile()
      const [, a = '', b = ''] = /^diff --git (\S+) (\S+)$/.exec(line) ?? []
      current = { path: stripPrefix(b), oldPath: stripPrefix(a), status: 'modified', binary: false, hunks: [] }
      continue
    }
    if (current === undefined) continue
    const header = hunkHeader.exec(line)
    if (header !== null) {
      closeHunk()
      const oldStart = Number(header[1])
      const newStart = Number(header[3])
      hunk = {
        header: {
          header: line,
          oldStart,
          oldLines: header[2] === undefined ? 1 : Number(header[2]),
          newStart,
          newLines: header[4] === undefined ? 1 : Number(header[4]),
          lines: [],
        },
        lines: [],
        oldLine: oldStart,
        newLine: newStart,
      }
      continue
    }
    if (hunk !== undefined) {
      if (line.startsWith('+')) hunk.lines.push({ kind: 'add', text: line.slice(1), oldLine: null, newLine: hunk.newLine++ })
      else if (line.startsWith('-')) hunk.lines.push({ kind: 'delete', text: line.slice(1), oldLine: hunk.oldLine++, newLine: null })
      else if (line.startsWith(' ')) hunk.lines.push({ kind: 'context', text: line.slice(1), oldLine: hunk.oldLine++, newLine: hunk.newLine++ })
      continue
    }
    if (line.startsWith('new file mode')) current.status = 'added'
    else if (line.startsWith('deleted file mode')) current.status = 'deleted'
    else if (line.startsWith('rename from ')) {
      current.status = 'renamed'
      current.oldPath = line.slice('rename from '.length)
    } else if (line.startsWith('rename to ')) current.path = line.slice('rename to '.length)
    else if (line.startsWith('Binary files ')) current.binary = true
  }
  closeFile()
  return files
}

/** True when `line` on `side` is a line the diff shows (context, added or deleted), so a comment there has an anchor. */
export const anchorExists = (file: DiffFile, line: number, side: 'new' | 'old') =>
  file.hunks.some(hunk => hunk.lines.some(entry => (side === 'new' ? entry.newLine === line : entry.oldLine === line)))
