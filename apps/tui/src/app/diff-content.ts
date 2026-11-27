/** One line of a unified patch, classified for its coloring, its glyph and what a hunk jump lands on. */
export interface PatchLine {
  readonly text: string
  /** `file`: a `---` or `+++` path, `hunk`: an `@@` header, `add`/`remove`/`context`: a diff body line, `tail`: the patch's end marker. */
  readonly kind: 'file' | 'hunk' | 'add' | 'remove' | 'context' | 'tail'
}

const pathMarker = /\+\+\+ |--- (?:a|b)\//

/**
 * A text's lines read as a unified patch where they are one. Colored by kind, never by position: a line starting with
 * `+` is an addition only inside the patch, because a log or a list of names also starts with one.
 */
const readLines = (text: string): ReadonlyArray<PatchLine> => {
  const lines = text.split('\n')
  const first = lines.findIndex(line => line.startsWith('@@') || pathMarker.test(line) || line === '---' || line === '+++')
  return lines.map((line, index) => ({ text: line, kind: kindOf(line, index, first === -1 ? undefined : first) }))
}

const kindOf = (line: string, index: number, patchStart: number | undefined): PatchLine['kind'] => {
  if (patchStart === undefined || index < patchStart) return 'context'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('diff ') || line.startsWith('+++ ') || line.startsWith('--- ')) return 'file'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'remove'
  if (line.startsWith('\\')) return 'tail'
  return 'context'
}

/**
 * The glyph a line shows before its text: the sign a diff reader scans for, never color alone. A line that already starts
 * with its sign (`+added`, `@@ -1 +1 @@`) gets none; the file headers get `#`, and the rest a blank for their column.
 */
const glyphOf = (line: PatchLine): string => {
  switch (line.kind) {
    case 'file':
      return line.text.startsWith('diff ') ? ' ' : '#'
    case 'context':
      return ' '
    case 'tail':
      return '\\'
    case 'add':
    case 'remove':
    case 'hunk':
      return ''
  }
}

/**
 * The line count, additions and removals of a typed patch: the inspect view's header, read from the decoded lines rather
 * than from the text again.
 */
const summaryOf = (lines: ReadonlyArray<PatchLine>) => ({
  lines: lines.length,
  added: lines.filter(line => line.kind === 'add').length,
  removed: lines.filter(line => line.kind === 'remove').length,
  hunks: lines.filter(line => line.kind === 'hunk').length,
})

/** A unified patch, read rather than sniffed: its lines are a patch when it has a hunk or a file header. */
export class Patch {
  static readonly lines = readLines
  static readonly glyph = glyphOf
  static readonly summary = summaryOf
}
