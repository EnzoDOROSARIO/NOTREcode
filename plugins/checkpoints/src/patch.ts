import type { DiffFile, FileChange } from './contracts.ts'

/** Bound of a returned patch by default; the jj/git runners keep at most 64 KiB of output. */
export const defaultMaxPatchBytes = 60_000

/** One file's line counts in a unified patch. */
interface PatchStats {
  readonly additions: number
  readonly deletions: number
}

/** A unified patch cut to the byte bound, and whether the cut left files out. */
interface ClippedPatch {
  readonly patch: string
  readonly truncated: boolean
}

/**
 * Cuts a unified patch to `maxBytes` at the last `diff --git` header that fits, so every file kept is whole. The runner
 * keeps the last 64 KiB of a larger output with a `… (` marker: that partial first file is dropped the same way.
 */
export const clipPatch = (output: string, maxBytes: number): ClippedPatch => {
  const clipped = output.startsWith('… (')
  const full = clipped ? output.slice(Math.max(0, output.indexOf('\ndiff --git ') + 1)) : output
  if (full.length <= maxBytes) return { patch: full, truncated: clipped }
  const cut = full.lastIndexOf('\ndiff --git ', maxBytes)
  return { patch: cut <= 0 ? '' : full.slice(0, cut), truncated: true }
}

/** The path a `diff --git` section concerns: the new side, or the old side for a removal. */
const sectionPath = (lines: ReadonlyArray<string>): string | undefined => {
  const created = lines.find(line => line.startsWith('+++ '))
  if (created !== undefined && created !== '+++ /dev/null') return created.slice('+++ b/'.length)
  const removed = lines.find(line => line.startsWith('--- '))
  if (removed !== undefined && removed !== '--- /dev/null') return removed.slice('--- a/'.length)
  const header = lines[0] ?? ''
  const fromHeader = /\sb\/(.+)$/u.exec(header)?.[1]
  return fromHeader
}

/** Line counts per file of a `--git` unified patch. Lines before the first section (a runner-clipped head) are skipped. */
const patchStats = (patch: string): ReadonlyMap<string, PatchStats> => {
  const lines = patch.split('\n')
  const first = lines.findIndex(line => line.startsWith('diff --git '))
  const stats = new Map<string, PatchStats>()
  if (first === -1) return stats
  const sections: Array<Array<string>> = []
  for (const line of lines.slice(first)) {
    if (line.startsWith('diff --git ')) sections.push([line])
    else sections.at(-1)?.push(line)
  }
  for (const section of sections) {
    const path = sectionPath(section)
    if (path === undefined) continue
    let additions = 0
    let deletions = 0
    for (const line of section) {
      if (line.startsWith('+') && !line.startsWith('+++ ')) additions += 1
      else if (line.startsWith('-') && !line.startsWith('--- ')) deletions += 1
    }
    stats.set(path, { additions, deletions })
  }
  return stats
}

/** The changed files with their patch counts; a file the patch has no section for keeps null counts. */
export const diffFiles = (changes: ReadonlyArray<FileChange>, patch: string): ReadonlyArray<DiffFile> => {
  const stats = patchStats(patch)
  return changes.map(change => {
    const found = stats.get(change.path)
    return { ...change, additions: found?.additions ?? null, deletions: found?.deletions ?? null } satisfies DiffFile
  })
}
