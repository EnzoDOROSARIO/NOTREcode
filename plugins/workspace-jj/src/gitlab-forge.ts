import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, Option, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { pullRequestAlias, PullRequestRefused, type PullRequestSummary } from './pull-request-contracts.ts'

/**
 * One merge request as GitLab REST v4 records it. `iid` is the per-project number a URL shows, and `opened` is v4's name
 * for an open merge request, so both are mapped here rather than leaking into `PullRequestSummary`.
 */
const GitLabMergeRequest = Schema.Struct({
  iid: Schema.Int.check(Schema.isGreaterThan(0)),
  title: Schema.String,
  web_url: Schema.String,
  state: Schema.Literals(['opened', 'closed', 'merged', 'locked']),
  source_branch: Schema.String,
  target_branch: Schema.String,
})
type GitLabMergeRequest = typeof GitLabMergeRequest.Type
const decodeMergeRequests = Schema.decodeUnknownEffect(Schema.Array(GitLabMergeRequest))

/** What v4 calls the two states a thread shows: a merged or locked merge request is closed to us. */
const stateOf = (state: GitLabMergeRequest['state']): PullRequestSummary['state'] => (state === 'opened' ? 'open' : 'closed')

const convert = (mergeRequest: GitLabMergeRequest): PullRequestSummary => ({
  number: mergeRequest.iid,
  title: mergeRequest.title,
  url: mergeRequest.web_url,
  state: stateOf(mergeRequest.state),
  head: mergeRequest.source_branch,
  base: mergeRequest.target_branch,
})

const refused = (message: string, hint: string) => new PullRequestRefused({ message, hint })

/** A bounded, single-line slice of a response body: enough to say why, never a wholesale payload. */
const detail = (body: string) => body.replace(/\s+/gu, ' ').trim().slice(0, 200)

export interface GitLabForgeOptions {
  /** The project path from the workspace own `origin`, subgroups included: `group/subgroup/project`. */
  readonly project: string
  /** The `secret:ALIAS` reference; resolved server-side per call and never returned. */
  readonly secret: string
  /** The transport: the fetch client in an installation, an in-process fake in tests. */
  readonly client: HttpClient.HttpClient
  /** The GitLab API origin, `https://gitlab.com/api/v4` by default; a self-hosted host or a test supplies its own. */
  readonly apiBase?: string | undefined
}

/**
 * The GitLab half of the forge seam: list and open merge requests with a token resolved from a `secret:ALIAS` reference.
 * The project path comes from the workspace own `origin`, so a caller cannot aim the token at another project; a redirect
 * is not followed, so a response cannot forward the token header. A merge request is GitLab's pull request: same two
 * states, same summary, so the operations above stay forge-neutral.
 */
export const makeGitLabForge = (options: GitLabForgeOptions) => {
  const apiBase = (options.apiBase ?? 'https://gitlab.com/api/v4').replace(/\/+$/u, '')
  const projectPath = `/projects/${encodeURIComponent(options.project)}/merge_requests`
  const host = apiBase.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').split('/')[0] ?? apiBase

  const request = (input: { readonly method: 'GET' | 'POST'; readonly query?: string; readonly body?: string }) =>
    Effect.gen(function* () {
      const secrets = yield* Effect.serviceOption(Secrets)
      if (Option.isNone(secrets))
        return yield* Effect.fail(
          refused(
            'No secret store is loaded, so the GitLab token cannot be resolved.',
            'Enable the secrets plugin (`notre plugins enable secrets`), then retry.',
          ),
        )
      const alias = pullRequestAlias(options.secret)
      const token = yield* secrets.value
        .resolve(options.secret)
        .pipe(
          Effect.mapError(() =>
            refused(
              `The GitLab token ${options.secret} is not set.`,
              'Run `notre secrets set ' + alias + '`, or export that variable in the server environment.',
            ),
          ),
        )
      const url = `${apiBase}${projectPath}${input.query ?? ''}`
      const call = (input.method === 'GET' ? HttpClientRequest.get(url) : HttpClientRequest.post(url)).pipe(
        HttpClientRequest.setHeader('private-token', Redacted.value(token)),
        HttpClientRequest.setHeader('accept', 'application/json'),
      )
      const response = yield* options.client
        .execute(input.body === undefined ? call : call.pipe(HttpClientRequest.bodyText(input.body, 'application/json')))
        .pipe(
          // Refuse a redirect instead of following it: a 302 to another host would forward the private token header, and
          // the configured API origin is the only place this token may go.
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error', credentials: 'omit' }),
          Effect.mapError(() => refused('GitLab could not be reached.', `Check that this machine can reach ${host}, then retry.`)),
        )
      const status = response.status
      if (status >= 200 && status < 300)
        return yield* response.json.pipe(
          Effect.mapError(() => refused('GitLab answered with no readable JSON.', 'Retry once; a proxy may be rewriting the response.')),
        )
      const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
      const limited = status === 429 || (status === 403 && response.headers['ratelimit-remaining'] === '0')
      if (limited) return yield* Effect.fail(refused('GitLab rate limit reached.', 'Wait for the rate limit to reset (at most an hour), then retry.'))
      if (status === 400 || status === 409 || status === 422)
        return yield* Effect.fail(
          refused(
            `GitLab refused the merge request: ${detail(body)}`,
            input.method === 'POST'
              ? 'Push the branch first (`jj git push --bookmark <branch>`), then retry.'
              : 'Check the branch filter and the project path, then retry.',
          ),
        )
      if (status === 401 || status === 403)
        return yield* Effect.fail(
          refused(`GitLab refused the token (${status}).`, 'Give the token the `api` scope: `notre secrets set ' + alias + '`, then retry.'),
        )
      return yield* Effect.fail(refused(`GitLab request failed (${status}: ${detail(body)}).`, 'Retry once; if it persists, check the GitLab status page.'))
    }).pipe(Effect.withSpan('pull request request', { attributes: { project: options.project, method: input.method } }))

  return {
    /** Merge requests of the project, optionally only one branch ones. */
    list: (input: { readonly head?: string | undefined; readonly state?: 'open' | 'closed' | 'all' | undefined }) =>
      Effect.gen(function* () {
        const state = input.state === 'open' ? 'opened' : (input.state ?? 'all')
        const head = input.head === undefined ? '' : `&source_branch=${encodeURIComponent(input.head)}`
        const json = yield* request({ method: 'GET', query: `?state=${state}&per_page=50${head}` })
        const rows = yield* decodeMergeRequests(json).pipe(
          Effect.mapError(() =>
            refused('GitLab answered a merge request this operation does not recognize.', 'Retry once; if it keeps happening the GitLab API changed.'),
          ),
        )

        return rows.map(convert)
      }),
    create: (input: { readonly title: string; readonly body: string; readonly head: string; readonly base: string }) =>
      Effect.gen(function* () {
        const json = yield* request({
          method: 'POST',
          body: JSON.stringify({ source_branch: input.head, target_branch: input.base, title: input.title, description: input.body }),
        })
        const row = yield* Schema.decodeUnknownEffect(GitLabMergeRequest)(json).pipe(
          Effect.mapError(() =>
            refused('GitLab answered a merge request this operation does not recognize.', 'Retry once; if it keeps happening the GitLab API changed.'),
          ),
        )

        return convert(row)
      }),
  }
}
