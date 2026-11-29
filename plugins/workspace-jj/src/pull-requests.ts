import { contribute, type Contribution } from '@maocode/kernel'
import { Effect } from 'effect'
import type { HttpClient } from 'effect/http'
import type { GitCommandFailed, JjCommandFailed, Workspace, WorkspaceMissingDirectory, WorkspaceNotFound, WorkspaceStorageFailure } from './contracts.ts'
import { makeGitHubForge } from './github-forge.ts'
import { PullRequestRefused, threadPullRequestList, threadPullRequestOpen } from './pull-request-contracts.ts'
import type { Git } from './git.ts'
import type { Jj } from './jj.ts'

/** What a workspace contributes to publishing: its branch, its GitHub origin, and whether it is safe to publish. */
export interface ForgeInspection {
  readonly supported: boolean
  readonly clean: boolean
  readonly owner: string | null
  readonly repo: string | null
  readonly branch: string | null
  readonly base: string
}

export type ForgeError = WorkspaceNotFound | WorkspaceMissingDirectory | WorkspaceStorageFailure | JjCommandFailed | GitCommandFailed

export interface ForgeInspectionDependencies {
  readonly load: (thread: string) => Effect.Effect<Workspace, ForgeError>
  readonly requireDirectory: (workspace: Workspace) => Effect.Effect<void, ForgeError>
  readonly jj: Jj
  readonly git: Git
}

const refused = (message: string, hint: string) => new PullRequestRefused({ message, hint })

const originPattern = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/

/**
 * Reads what a forge needs from the workspace itself: its own `origin`, its single current bookmark and whether the
 * working copy is empty. A multi-repository workspace has one branch per repository, so it reports `supported: false`
 * rather than picking one.
 */
export const makeForgeInspection =
  (deps: ForgeInspectionDependencies) =>
  (thread: string): Effect.Effect<ForgeInspection, ForgeError> =>
    Effect.gen(function* () {
      const workspace = yield* deps.load(thread)
      yield* deps.requireDirectory(workspace)
      const unsupported = { supported: false, clean: false, owner: null, repo: null, branch: null, base: workspace.base }
      if (workspace.vcs === 'multi' || workspace.repos.length > 0) return unsupported
      const cwd = workspace.path
      let remote: string | undefined
      let branch: string | null = null
      let clean: boolean
      if (workspace.vcs === 'jj') {
        const remotes = yield* deps.jj.text(['git', 'remote', 'list'], { cwd })
        remote = remotes
          .split('\n')
          .find(line => line.startsWith('origin '))
          ?.slice('origin '.length)
          .trim()
        clean = (yield* deps.jj.text(['log', '--no-graph', '-r', '@', '-T', 'empty'], { cwd })) === 'true'
        const bookmarks = yield* deps.jj.text(['bookmark', 'list', '-r', '@-', '-T', 'name ++ "\\n"'], { cwd })
        const names = [
          ...new Set(
            bookmarks
              .split('\n')
              .map(line => line.trim())
              .filter(name => name.length > 0),
          ),
        ]
        branch = names.length === 1 ? (names[0] ?? null) : null
      } else {
        const config = yield* deps.git.raw(['config', '--get', 'remote.origin.url'], { cwd })
        remote = config.exitCode === 0 ? config.stdout.trim() : undefined
        clean = (yield* deps.git.text(['status', '--porcelain'], { cwd })).length === 0
        const head = yield* deps.git.raw(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd })
        branch = head.exitCode === 0 ? head.stdout.trim() : null
      }
      const match = remote === undefined ? null : originPattern.exec(remote)
      return { supported: true, clean, owner: match?.[1] ?? null, repo: match?.[2] ?? null, branch, base: workspace.base } satisfies ForgeInspection
    })

export interface PullRequestDependencies extends ForgeInspectionDependencies {
  /** The installation `secret:ALIAS` reference; `undefined` keeps publishing off. */
  readonly secret: string | undefined
  readonly http: HttpClient.HttpClient | undefined
  /** Default `https://api.github.com`; a recorded fixture supplies its own transport. */
  readonly apiBase: string | undefined
}

/**
 * `thread.pullRequest.open` and `thread.pullRequest.list` over the workspace own GitHub origin. Off unless the
 * installation names a token reference; every refusal names one next step, and nothing here pushes or fetches.
 */
export const pullRequestContributions = (deps: PullRequestDependencies): ReadonlyArray<Contribution> => {
  const inspect = makeForgeInspection(deps)
  const configured = deps.secret !== undefined && deps.secret.length > 0 && deps.http !== undefined
  const http = deps.http

  const off = refused(
    'Pull request publishing is off: this installation configures no GitHub token reference.',
    'Turn it on with `mao config set workspace.pullRequests.secret secret:GITHUB` (the alias, never the token itself), then retry.',
  )

  /** The workspace inspection, with its own errors turned into refusals that name one next step. */
  const inspectOf = (thread: string) =>
    inspect(thread).pipe(
      Effect.mapError(error =>
        error._tag === 'WorkspaceNotFound'
          ? refused(`Thread ${thread} has no workspace to publish.`, 'Create one (`mao workspaces create <project>`), then retry.')
          : error._tag === 'WorkspaceMissingDirectory'
            ? refused(`The workspace directory of thread ${thread} is gone.`, 'Recreate it (`mao workspaces create <project>`), then retry.')
            : refused('The workspace could not be read.', 'Run `mao workspaces status` in the thread to see why, then retry.'),
      ),
    )

  /** The workspace as the forge sees it: configured, single-repository, with a GitHub origin and a branch. */
  const prepare = (thread: string) =>
    Effect.gen(function* () {
      if (!configured || http === undefined) return yield* Effect.fail(off)
      const inspection = yield* inspectOf(thread)
      if (!inspection.supported)
        return yield* Effect.fail(
          refused(
            'This thread workspace spans several repositories, so there is no single branch to publish.',
            'Publish from a single-repository thread workspace; multi-repository publishing is not supported yet.',
          ),
        )
      if (inspection.owner === null || inspection.repo === null)
        return yield* Effect.fail(
          refused(
            'This workspace has no GitHub origin remote.',
            'Add one inside the workspace (`git remote add origin git@github.com:<owner>/<repo>.git`), then retry.',
          ),
        )
      const forge = makeGitHubForge({
        owner: inspection.owner,
        repo: inspection.repo,
        secret: deps.secret ?? '',
        client: http,
        apiBase: deps.apiBase,
      })
      return { inspection, forge }
    })

  return [
    contribute(threadPullRequestList).impl({
      name: 'github',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const { forge } = yield* prepare(input.thread)
          const pullRequests = yield* forge.list({ head: input.head, state: input.state })
          return { pullRequests }
        }).pipe(Effect.withSpan('pull request list', { attributes: { thread: input.thread } })),
    }),

    contribute(threadPullRequestOpen).impl({
      name: 'github',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const { inspection, forge } = yield* prepare(input.thread)
          if (!inspection.clean)
            return yield* Effect.fail(
              refused(
                'The workspace has uncommitted changes.',
                'Snapshot them first (`mao workspaces snapshot --message <text>`), then retry: a pull request publishes committed work only.',
              ),
            )
          const head = input.head ?? inspection.branch
          if (head === null)
            return yield* Effect.fail(
              refused('The workspace has no single current bookmark to publish.', 'Create one in the workspace (`jj bookmark create <name>`), then retry.'),
            )
          const base = input.base ?? inspection.base
          const existing = yield* forge.list({ head, state: 'open' })
          const open = existing.find(pullRequest => pullRequest.state === 'open')
          if (open !== undefined)
            return yield* Effect.fail(
              refused(
                `This branch already has an open pull request (${open.url}).`,
                'Open it, or push more commits to it: this operation never opens a second pull request for one branch.',
              ),
            )
          return yield* forge.create({ title: input.title, body: input.body ?? '', head, base })
        }).pipe(Effect.withSpan('pull request open', { attributes: { thread: input.thread } })),
    }),
  ]
}
