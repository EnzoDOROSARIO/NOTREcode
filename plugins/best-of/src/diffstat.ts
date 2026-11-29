/**
 * A `workspaces.diff` patch reduced to what a comparison needs: which files it touches, how many lines each side gains,
 * and whether the patch was cut before the end. Pure, so the fan-out's evidence is testable without a repository.
 */

export interface Diffstat {
  /** One entry per file header, in patch order. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly added: number; readonly removed: number }>
  readonly added: number
  readonly removed: number
  /** True when the patch was cut before its last file: the counts then describe only what was kept. */
  readonly truncated: boolean
}

/** `diff --git a/x b/y` headers and the file a rename or a new file names. */
const fileHeader = /^diff --git a\/(.+?) b\/(.+)$/
const renamedTo = /^\+\+\+ b\/(.+)$/
const addedLine = /^\+(?!\+\+ )/
const removedLine = /^-(?!-- )/

/**
 * Counts a unified `--git` patch. Hunks are not parsed: a `+`/`-` line outside a header is exactly a gained or lost
 * line, and `\ No newline at end of file` markers touch neither.
 */
export const diffstatOf = (patch: string, truncated = false): Diffstat => {
  const files: Array<{ path: string; added: number; removed: number }> = []
  let current: { path: string; added: number; removed: number } | undefined
  for (const line of patch.split('\n')) {
    const header = fileHeader.exec(line)
    if (header !== null) {
      current = { path: header[2] ?? '', added: 0, removed: 0 }
      files.push(current)
      continue
    }
    const renamed = renamedTo.exec(line)
    if (renamed !== null && current !== undefined) {
      current.path = renamed[1] ?? current.path
      continue
    }
    if (current === undefined) continue
    if (addedLine.test(line)) current.added += 1
    else if (removedLine.test(line)) current.removed += 1
  }
  return {
    files,
    added: files.reduce((total, file) => total + file.added, 0),
    removed: files.reduce((total, file) => total + file.removed, 0),
    truncated,
  }
}
