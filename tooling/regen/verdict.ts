/**
 * What one generator's `--check` answered, read from its exit code and stdout alone.
 *
 * A check that cannot run says nothing about the generated files. On a copy of the tree that is exactly what happens —
 * no `node_modules`, a boot that crashes — and `regen --check` used to print `stale: <files>` for it, which sent people
 * looking for a VCS or a cache dependency that is not there. Only a check that ran and disagreed with the tree is stale.
 */

export interface CheckAnswer {
  /** The generator's exit code. */
  readonly code: number
  /** What the generator printed, stdout and stderr together. */
  readonly output: string
  /** The generated files of this entry still holding conflict markers after it ran. */
  readonly conflicted: ReadonlyArray<string>
  /** The files this entry owns, named when its answer is stale. */
  readonly paths: ReadonlyArray<string>
}

/** A failed check: stale means the tree disagrees, failed means the check never answered. */
export type CheckVerdict = {
  readonly kind: 'stale' | 'failed'
  /** The files to name: the entry's own when stale, none when the check could not run. */
  readonly paths: ReadonlyArray<string>
  readonly output: string
}

/**
 * The verdict of one check, from its tree alone: no VCS, no mtime, no cache. `undefined` means current.
 *
 * A nonzero exit is `failed` before anything else: the generator never compared its output with the files, so naming
 * them stale (what the old message did) is a wrong diagnosis with a wrong hint.
 */
export const verdictOf = (answer: CheckAnswer): CheckVerdict | undefined => {
  if (answer.code !== 0) return { kind: 'failed', paths: [], output: answer.output }
  if (answer.conflicted.length === 0) return undefined
  return { kind: 'stale', paths: answer.paths, output: `${answer.output}\nholds conflict markers in ${answer.conflicted.join(', ')}`.trim() }
}
