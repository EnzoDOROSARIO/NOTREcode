import type { Host } from './config.ts'

/**
 * Beaming one host's worktree branch to `origin` from the coordinating machine, for hosts whose deploy key can only read.
 * The plan is argv only: the caller runs it, so a dry run prints exactly what a real relay would do and nothing here can
 * touch a remote by accident.
 */

const relayRefPrefix = 'relay-'

interface SkippedBranch {
  readonly branch: string
  readonly reason: string
}

export interface RelayPlan {
  readonly run: ReadonlyArray<ReadonlyArray<string>>
  readonly skipped: ReadonlyArray<SkippedBranch>
}

export const relayPlan = (host: Host, branches: ReadonlyArray<string>, skipPrefixes: ReadonlyArray<string>): RelayPlan => {
  const run: Array<ReadonlyArray<string>> = []
  const skipped: Array<SkippedBranch> = []
  for (const branch of branches) {
    const prefix = skipPrefixes.find(candidate => branch.startsWith(candidate))
    if (prefix !== undefined) {
      skipped.push({ branch, reason: `branch prefix "${prefix}" is local-only` })
      continue
    }
    if (branch === host.name) {
      skipped.push({ branch, reason: 'branch is named after the host itself' })
      continue
    }
    if (host.transport !== 'ssh') {
      skipped.push({ branch, reason: 'a local host needs no relay' })
      continue
    }
    const staging = `${relayRefPrefix}${branch}`
    run.push(['git', 'fetch', `${host.target ?? ''}:${host.worktrees}/${branch}`, `+HEAD:refs/heads/${staging}`])
    run.push(['git', 'push', '-f', 'origin', `refs/heads/${staging}:refs/heads/${branch}`])
  }
  return { run, skipped }
}
