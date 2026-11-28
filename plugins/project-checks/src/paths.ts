import type { CheckDefinition } from './contracts.ts'

/**
 * Which declared checks a changed-path set requires. A check with no `paths` (or an empty list) is always required; a
 * check with paths is required when a changed path is one of them or lies under one. Matching is on whole segments, so
 * `pkg` covers `pkg/src/a.ts` and not `pkg-other/a.ts`, and there are no globs: a path map a person cannot read at a
 * glance is worse than the gates it saves.
 *
 * No changed-path set means the caller does not know what moved, so every check runs: the safe default, and how every
 * project behaves until it declares `paths`.
 */
/** Which declared checks a changed-path set selects, and which it leaves out. */
export interface CheckSelection {
  readonly selected: ReadonlyArray<CheckDefinition>
  readonly skipped: ReadonlyArray<CheckDefinition>
}

export const selectChecks = (input: {
  readonly changedPaths: ReadonlyArray<string> | undefined
  readonly declared: ReadonlyArray<CheckDefinition>
}): CheckSelection => {
  const changed = (input.changedPaths ?? []).map(path => path.replace(/\/+$/u, '')).filter(path => path.length > 0)
  if (changed.length === 0) return { selected: input.declared, skipped: [] }
  const covers = (path: string) => changed.some(file => file === path || file.startsWith(`${path}/`))
  const selected: Array<CheckDefinition> = []
  const skipped: Array<CheckDefinition> = []
  for (const check of input.declared) {
    const paths = check.paths ?? []
    if (paths.length === 0 || paths.some(covers)) selected.push(check)
    else skipped.push(check)
  }
  return { selected, skipped }
}
