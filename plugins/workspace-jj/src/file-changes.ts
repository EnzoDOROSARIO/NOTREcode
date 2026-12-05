import type { VcsFileChange } from './vcs-contracts.ts'

/** A changed file as a summary line names it, before its lines are counted. */
type ChangedFile = Omit<VcsFileChange, 'additions' | 'deletions'>

const lines = (output: string) => output.split('\n').filter(line => line.trim().length > 0)

/** Git's status letters (`git diff --name-status`) and jj's (`jj diff --summary`) share their first letter. */
const statusOf = (letter: string): VcsFileChange['status'] => {
  if (letter === 'A') return 'added'
  if (letter === 'D') return 'deleted'
  if (letter === 'R') return 'renamed'
  if (letter === 'C') return 'copied'
  return 'modified'
}

/** `jj diff --summary`: one `M path` line per file. */
const fromJjSummary = (output: string): Array<ChangedFile> => lines(output).map(line => ({ path: line.slice(2), status: statusOf(line.slice(0, 1)) }))

/** `git diff --name-status -M`: a status, a tab, then one path or a rename's two, read as `old => new`. */
const fromGitNameStatus = (output: string): Array<ChangedFile> =>
  lines(output).map(line => {
    const [status = 'M', ...paths] = line.split('\t')
    return { path: paths.join(' => '), status: statusOf(status.slice(0, 1)) }
  })

/** The changed files of a revision or a workspace, read from either VCS's own summary. */
export const FileChanges = { statusOf, fromJjSummary, fromGitNameStatus }
