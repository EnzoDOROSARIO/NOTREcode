# Thread pull requests plan

## Outcome

A user can publish a thread workspace branch as a pull request and list the pull requests of its repository, from any
channel, as typed operations. Opt-in: an installation that never configures a token reference cannot publish, and its
refusal names the one command that turns it on.

## Operations

| Id                           | Kind     | Input                                                      | Output                    |
| ---------------------------- | -------- | ---------------------------------------------------------- | ------------------------- |
| `thread.pullRequest.open`    | mutation | `thread`, `title`, `body?`, `head?`, `base?`, `confirm: true` | `PullRequestSummary`      |
| `thread.pullRequest.list`    | query    | `thread`, `head?`, `state?` (open \| closed \| all)        | `{ pullRequests: [...] }` |
| `workspaces.forgeInspection` | query    | `thread`                                                   | origin owner/repo, branch, clean, base |

`PullRequestSummary` is `{ number, title, url, state, head, base }`: no body, no author, no diff, so a thread can show a
pull request without copying someone else's text into a model context.

**Opt-in, no default.** `confirm: Schema.Literal(true)` is required by `thread.pullRequest.open`: a missing or `false`
value fails input decoding before any effect runs, and the field's description says why. Listing takes no opt-in because
it publishes nothing.

## Forge seam

`makeGitHubForge({ owner, repo, secret, client, apiBase? })` is the whole GitHub surface: `list` and `create` over an
injected `HttpClient`, so tests replay a recorded fixture and an installation injects the fetch client. Owner and
repository come from the workspace's own origin, never from operation input, so a caller cannot aim the token at another
repository; a redirect is not followed, so a response cannot forward the `Authorization` header.

GitLab is the named follow-up: the seam is the adapter, not the operation, so a second adapter lands behind the same
`thread.pullRequest.*` contracts with its own origin pattern. Nothing in the kernel learns what a forge is, and
`pr-steward` (which watches a pull request) keeps working unchanged.

## Credentials

1. Configuration holds `workspace.pullRequests.secret`, a `secret:ALIAS` reference (`secret:GITHUB`), never a token.
2. `Secrets.resolve` runs server-side per call and returns a `Redacted`: the value never reaches an operation output, a
   span, an error message or a client. A missing token refuses with `mao secrets set <alias>`.
3. No ambient credential: unlike `pr-steward`, which shells out to `gh` and inherits the owner's login, this never
   spawns `gh` and never reads an ambient token. An environment variable counts only when the installation maps the alias
   to it.

## Refusals, each with one next step

| Situation                       | Message                                                | Next step                                                     |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------- |
| No configured secret (off)      | "Pull request publishing is off ..."                   | `mao config set workspace.pullRequests.secret secret:GITHUB`  |
| No workspace                    | "Thread <id> has no workspace to publish."             | `mao workspaces create <project>`                             |
| Workspace folder gone           | "The workspace directory ... is gone."                 | `mao workspaces create <project>`                             |
| Multi-repository workspace      | "... no single branch to publish."                     | publish from a single-repository workspace                    |
| No GitHub origin                | "This workspace has no GitHub origin remote."          | `git remote add origin git@github.com:<owner>/<repo>.git`     |
| Uncommitted changes             | "The workspace has uncommitted changes."               | `mao workspaces snapshot --message <text>`                    |
| No single current bookmark      | "... no single current bookmark to publish."           | `jj bookmark create <name>`                                   |
| Branch already has an open PR   | "This branch already has an open pull request (<url>)."| open it, or push more commits to it                           |
| Branch not pushed (GitHub 422)  | "GitHub refused the pull request: ..."                 | `jj git push --bookmark <branch>`                             |
| Rate limit (429, or 403 with 0) | "GitHub rate limit reached."                           | wait for the reset (at most an hour), then retry              |
| Missing token                   | "The GitHub token secret:GITHUB is not set."           | `mao secrets set GITHUB`                                      |
| No secret store loaded          | "No secret store is loaded ..."                        | `mao plugins enable secrets`                                  |
| Token refused (401/403)         | "GitHub refused the token (<status>)."                 | `mao secrets set <alias>` with repository access              |
| Unreachable or unreadable answer| "GitHub could not be reached." / "... no readable JSON."| retry; check the machine reaches api.github.com               |

It never pushes, never fetches, never opens a second pull request for one branch, and never logs a request body or a
credential: one span per unit with owner, repository, method and thread only.

## Landed chunks

1. Contracts: `pull-request-contracts.ts` (both operations, the summary, the refusal) registered in `workspaceOperations`.
2. Forge adapter: `github-forge.ts` (list/create, Schema-decoded responses, refusal mapping, no redirects).
3. Workspace read: `workspaces.forgeInspection` in `contracts.ts` and `workspaces.ts`, shared with publishing through
   `makeForgeInspection` so one read answers both.
4. Orchestration and config: `pull-requests.ts` wired in `workspaces.ts`; `workspace.pullRequests` in
   `capability-builtins`; the transport is built only when publishing is on.

## Tests

1. `test/github-forge.test.ts`: the recorded fixture (`test/fixtures/github-pulls.json`) replayed through an in-process
   transport — list, create, exact request order; missing token and rate limit refuse with their next step and no
   request; no secret store refuses; the token never appears in the output.
2. `test/pull-request-contracts.test.ts`: `confirm` is required with no default; thread, title and branch decoding.
3. `test/pull-requests.system.test.ts`: a real jj workspace and kernel — open then list, a second open refused with the
   URL, uncommitted changes refused before any request, no origin refused, off-by-default refused with the config
   command, missing token refused with the secrets command and zero requests.

## Follow-ups

1. GitLab adapter behind the same seam, with its own origin pattern and token scope.
2. Publishing from a multi-repository workspace: one pull request per member repository, one approval covering them.
3. `thread.pullRequest.view` (one pull request with its checks) once something needs it: `pr-steward` already watches.
4. A pre-flight "is the branch pushed" check using the forge instead of GitHub's 422.
