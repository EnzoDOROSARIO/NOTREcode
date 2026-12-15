import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { Effect, Option, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { pullRequestAlias, PullRequestRefused, type PullRequestSummary } from './pull-request-contracts.ts'

const GitHubPullRequest = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  title: Schema.String,
  html_url: Schema.String,
  state: Schema.Literals(['open', 'closed']),
  head: Schema.Struct({ ref: Schema.String }),
  base: Schema.Struct({ ref: Schema.String }),
})
type GitHubPullRequest = typeof GitHubPullRequest.Type
const decodePullRequests = Schema.decodeUnknownEffect(Schema.Array(GitHubPullRequest))

const refused = (message: string, hint: string) => new PullRequestRefused({ message, hint })

const convert = (pr: GitHubPullRequest): PullRequestSummary => ({
  number: pr.number,
  title: pr.title,
  url: pr.html_url,
  state: pr.state,
  head: pr.head.ref,
  base: pr.base.ref,
})

/** A bounded, single-line slice of a response body: enough to say why, never a wholesale payload. */
const detail = (body: string) => body.replace(/\s+/gu, ' ').trim().slice(0, 200)

export interface GitHubForgeOptions {
  readonly owner: string
  readonly repo: string
  /** The `secret:ALIAS` reference; resolved server-side per call and never returned. */
  readonly secret: string
  /** The transport: a recorded fixture in tests, the fetch client in an installation. */
  readonly client: HttpClient.HttpClient
  /** `https://api.github.com` by default; tests replay their fixture from this origin. */
  readonly apiBase?: string | undefined
}

/**
 * The GitHub half of the forge seam: list and create pull requests with a token resolved from a `secret:ALIAS`
 * reference. The owner and repository come from the workspace own `origin`, so a caller cannot aim the token at another
 * repository; a redirect is not followed, so a response cannot forward the Authorization header.
 */
export const makeGitHubForge = (options: GitHubForgeOptions) => {
  const apiBase = options.apiBase ?? 'https://api.github.com'
  const repoPath = `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/pulls`

  const request = (input: { readonly method: 'GET' | 'POST'; readonly query?: string; readonly body?: string }) =>
    Effect.gen(function* () {
      const secrets = yield* Effect.serviceOption(Secrets)
      if (Option.isNone(secrets))
        return yield* Effect.fail(
          refused(
            'No secret store is loaded, so the GitHub token cannot be resolved.',
            'Enable the secrets plugin (`notre plugins enable secrets`), then retry.',
          ),
        )
      const alias = pullRequestAlias(options.secret)
      const token = yield* secrets.value
        .resolve(options.secret)
        .pipe(
          Effect.mapError(() =>
            refused(
              `The GitHub token ${options.secret} is not set.`,
              'Run `notre secrets set ' + alias + '`, or export that variable in the server environment.',
            ),
          ),
        )
      const url = `${apiBase}${repoPath}${input.query ?? ''}`
      const call = (input.method === 'GET' ? HttpClientRequest.get(url) : HttpClientRequest.post(url)).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.setHeaders({ accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }),
      )
      const response = yield* options.client
        .execute(input.body === undefined ? call : call.pipe(HttpClientRequest.bodyText(input.body, 'application/json')))
        .pipe(
          // Refuse a redirect instead of following it: a 302 to another host would forward the Authorization header, and
          // the fixed origin is the only place this token may go.
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error', credentials: 'omit' }),
          Effect.mapError(() => refused('GitHub could not be reached.', 'Check that this machine can reach api.github.com, then retry.')),
        )
      const status = response.status
      if (status >= 200 && status < 300)
        return yield* response.json.pipe(
          Effect.mapError(() => refused('GitHub answered with no readable JSON.', 'Retry once; a proxy may be rewriting the response.')),
        )
      const body = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
      const limited = status === 429 || (status === 403 && response.headers['x-ratelimit-remaining'] === '0')
      if (limited) return yield* Effect.fail(refused('GitHub rate limit reached.', 'Wait for the rate limit to reset (at most an hour), then retry.'))
      if (status === 422)
        return yield* Effect.fail(
          refused(
            `GitHub refused the pull request: ${detail(body)}`,
            input.method === 'POST' ? 'Push the branch first (`jj git push --bookmark <branch>`), then retry.' : 'Check the branch filter, then retry.',
          ),
        )
      if (status === 401 || status === 403)
        return yield* Effect.fail(
          refused(`GitHub refused the token (${status}).`, 'Give the token repository access: `notre secrets set ' + alias + '`, then retry.'),
        )
      return yield* Effect.fail(refused(`GitHub request failed (${status}: ${detail(body)}).`, 'Retry once; if it persists, check the GitHub status page.'))
    }).pipe(Effect.withSpan('pull request request', { attributes: { owner: options.owner, repo: options.repo, method: input.method } }))

  return {
    /** Pull requests of the repository, optionally only one branch ones. */
    list: (input: { readonly head?: string | undefined; readonly state?: 'open' | 'closed' | 'all' | undefined }) =>
      Effect.gen(function* () {
        const head = input.head === undefined ? '' : `&head=${encodeURIComponent(`${options.owner}:${input.head}`)}`
        const json = yield* request({ method: 'GET', query: `?state=${input.state ?? 'all'}&per_page=50${head}` })
        const rows = yield* decodePullRequests(json).pipe(
          Effect.mapError(() =>
            refused('GitHub answered a pull request this operation does not recognize.', 'Retry once; if it keeps happening the GitHub API changed.'),
          ),
        )

        return rows.map(convert)
      }),
    create: (input: { readonly title: string; readonly body: string; readonly head: string; readonly base: string }) =>
      Effect.gen(function* () {
        const json = yield* request({ method: 'POST', body: JSON.stringify({ title: input.title, body: input.body, head: input.head, base: input.base }) })
        const row = yield* Schema.decodeUnknownEffect(GitHubPullRequest)(json).pipe(
          Effect.mapError(() =>
            refused('GitHub answered a pull request this operation does not recognize.', 'Retry once; if it keeps happening the GitHub API changed.'),
          ),
        )

        return convert(row)
      }),
  }
}
