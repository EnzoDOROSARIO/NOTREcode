/* oxlint-disable antislop/no-export-bag -- one GitHub pull request seam: the plugins and the queue import the same fields, schema, remote parser and argument builders. */
import { Schema } from 'effect'
import type { PullRequestRefs } from './vcs-source-contracts.ts'

/**
 * The GitHub pull request reads that `gh pr view --json` feeds. One schema, one field list and one remote parser: the
 * workstream's Pull requests page, its code viewer and the integration queue all call these, so a field or an argument
 * cannot drift between readers.
 */

/** The fields `gh pr view --json` is asked for; `headRepositoryOwner` names a fork's owner, `headRepository` only its name. */
const ghFields = 'number,title,url,state,isDraft,author,isCrossRepository,headRefName,baseRefName,headRefOid,baseRefOid,headRepository,headRepositoryOwner'

export const GhPullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  isCrossRepository: Schema.Boolean,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  headRefOid: Schema.String,
  baseRefOid: Schema.String,
  headRepository: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  headRepositoryOwner: Schema.NullOr(Schema.Struct({ login: Schema.String })),
})
export type GhPullRequest = typeof GhPullRequest.Type

export const decodeGhPullRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(GhPullRequest))

/** `OPEN`, `CLOSED` and `MERGED` as gh prints them; anything else reads as closed, which only makes the refs sweepable. */
export const stateOf = (state: string): PullRequestRefs['state'] => {
  const upper = state.toUpperCase()
  return upper === 'OPEN' ? 'open' : upper === 'MERGED' ? 'merged' : 'closed'
}

/** A GitHub repository a remote URL names: `git@host:o/n.git`, `ssh://git@host/o/n`, `https://host/o/n.git`. */
export interface GithubRepository {
  readonly host: string
  readonly owner: string
  readonly name: string
}

export const parseGithubRemote = (url: string): GithubRepository | undefined => {
  const trimmed = url.trim()
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?(?<host>[^:/\s]+)(?::\d+)?[:/](?<owner>[^/\s]+)\/(?<name>[^/\s]+?)(?:\.git)?\/?$/iu.exec(trimmed)
  const groups = match?.groups
  if (groups === undefined) return undefined
  const host = groups['host']?.toLowerCase() ?? ''
  const owner = groups['owner'] ?? ''
  const name = groups['name'] ?? ''
  // gh speaks to github.com and GitHub Enterprise hosts only; a GitLab or a local path is not a forge it can read.
  if (!host.includes('github') || owner === '' || name === '') return undefined
  return { host, owner, name }
}

/** The `--repo` argument gh takes: `owner/name` on github.com, `host/owner/name` on an Enterprise host. */
export const repoArgument = (repository: GithubRepository) =>
  repository.host === 'github.com' ? `${repository.owner}/${repository.name}` : `${repository.host}/${repository.owner}/${repository.name}`

export const ghViewArgs = (number: number, repository: GithubRepository): ReadonlyArray<string> => [
  'pr',
  'view',
  String(number),
  '--repo',
  repoArgument(repository),
  '--json',
  ghFields,
]
