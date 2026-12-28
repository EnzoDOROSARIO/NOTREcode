/* oxlint-disable antislop/no-export-bag -- one pull request check seam: the queue operations, the lane and the close operation share these process readings and rules. */
import {
  type GhPullRequest,
  type GithubRepository,
  decodeGhPullRequest,
  ghViewArgs,
  parseGithubRemote,
  repoArgument,
} from '@notrecode/workspace/github-pull-request'
import { withoutCredentials } from '@notrecode/host/github-cli'
import { Context, Duration, Effect, Option } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { type PullRequestCommit, PullRequestMarks, type PullRequestRefusal } from './pull-request-mark.ts'
import { gitStoreOf, run } from './checkout-git.ts'

/**
 * The readings behind the pull request rules: the commit texts read in one strict `git log` call (with author and
 * parents), the queue's own addresses, and `gh pr view` asked three times 5 s apart with 20 s at most each. Every
 * failure here is a refusal, never an empty list or a pass.
 */

type Spawner = Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>

const settingName = 'integration-queue.ownAuthors'
const ghAttemptTimeout = '20 seconds'
const ghAttempts = 3
const ghRetryDelay = '5 seconds'
const logFormat = '%H%x00%P%x00%an%x00%ae%x00%B%x00'

const refusal = (input: {
  readonly message: string
  readonly hint: string
  readonly atNumbers?: ReadonlyArray<number>
  readonly numbers?: ReadonlyArray<number>
  readonly commit?: string | undefined
  readonly fetchFailed?: boolean | undefined
}): PullRequestRefusal => ({
  message: input.message,
  hint: input.hint,
  atNumbers: input.atNumbers ?? [],
  numbers: input.numbers ?? [],
  commit: input.commit,
  fetchFailed: input.fetchFailed,
})

type ProcessResult =
  | { readonly ok: false; readonly reason: string }
  | {
      readonly ok: true
      readonly exitCode: number | null
      readonly stdout: string
      readonly stderr: string
      readonly timedOut: boolean
      readonly truncated: boolean
    }

const said = (text: string) => withoutCredentials(text.trim()).split('\n').at(-1)?.trim().slice(0, 300) ?? ''

const processRun = (input: {
  readonly spawner: Spawner
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly timeout?: Duration.Input | undefined
  readonly maxBytes?: number | undefined
}): Effect.Effect<ProcessResult> =>
  Effect.result(
    run({
      spawner: input.spawner,
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      timeout: input.timeout ?? '30 seconds',
      maxBytes: input.maxBytes ?? 4 * 1024 * 1024,
    }),
  ).pipe(
    Effect.map(result => {
      if (result._tag === 'Failure') {
        const failure: unknown = result.failure
        const message =
          failure !== null && typeof failure === 'object' && 'message' in failure && typeof failure.message === 'string' ? failure.message : String(failure)
        return { ok: false, reason: `${input.command} could not start: ${withoutCredentials(message).slice(0, 300)}` } satisfies ProcessResult
      }
      const { exitCode, stdout, stderr, timedOut, truncated } = result.success
      if (timedOut) return { ok: false, reason: `${input.command} ${input.args.slice(0, 2).join(' ')} did not finish in time` } satisfies ProcessResult
      if (truncated) return { ok: false, reason: `${input.command} ${input.args.slice(0, 2).join(' ')} printed too much and was cut` } satisfies ProcessResult
      return { ok: true, exitCode, stdout, stderr, timedOut, truncated } satisfies ProcessResult
    }),
  )

export const parseLogText = (text: string): ReadonlyArray<PullRequestCommit> | undefined => {
  const chunks = text.split('\0')
  const commits: Array<PullRequestCommit> = []
  let index = 0
  while (index < chunks.length) {
    const raw = chunks[index] ?? ''
    if (index === chunks.length - 1 && raw.trim() === '') break
    const commit = raw.replace(/^\r?\n+/u, '').trim()
    if (commit === '') {
      index += 1
      continue
    }
    const parents = chunks[index + 1]
    const authorName = chunks[index + 2]
    const authorEmail = chunks[index + 3]
    const body = chunks[index + 4]
    if (parents === undefined || authorName === undefined || authorEmail === undefined || body === undefined) return undefined
    if (!/^[0-9a-f]{40,64}$/u.test(commit)) return undefined
    commits.push({
      commit,
      parents: parents.split(/\s+/u).filter(parent => parent !== ''),
      authorName,
      authorEmail,
      text: body.replaceAll('\r\n', '\n').trimEnd(),
    })
    index += 5
  }
  return commits
}

type LogRead = { readonly _tag: 'Ok'; readonly commits: ReadonlyArray<PullRequestCommit> } | { readonly _tag: 'Refused'; readonly refusal: PullRequestRefusal }

const readLog = Effect.fn('pull request read log')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly range: string
  readonly target: string
  readonly base: string
  readonly remote: string
}): Effect.fn.Return<LogRead> {
  const hint = `Run \`git log refs/remotes/${input.remote}/${input.base}..${input.target}\` in the queue repository, then enqueue again.`
  const ran = yield* processRun({
    spawner: input.spawner,
    command: 'git',
    args: ['--git-dir', input.gitDir, 'log', `--format=${logFormat}`, input.range],
    timeout: '30 seconds',
    maxBytes: 4 * 1024 * 1024,
  })
  if (!ran.ok)
    return { _tag: 'Refused', refusal: refusal({ message: `The commits of ${input.target} could not be read, so nothing of it lands: ${ran.reason}.`, hint }) }
  if (ran.exitCode !== 0)
    return {
      _tag: 'Refused',
      refusal: refusal({
        message: `The commits of ${input.target} could not be read, so nothing of it lands: git log exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}.`,
        hint,
      }),
    }
  const commits = ran.stdout.trim() === '' ? [] : parseLogText(ran.stdout)
  if (commits === undefined)
    return {
      _tag: 'Refused',
      refusal: refusal({
        message: `The commits of ${input.target} could not be read, so nothing of it lands: git log printed something this code cannot read.`,
        hint,
      }),
    }

  return { _tag: 'Ok', commits }
})

/** `git config user.email` and `jj config get user.email` in the queue's checkout, beside the configured `ownAuthors` list. */
export const readOwnAddresses = Effect.fn('pull request own addresses')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly repo?: string | undefined
  readonly configured?: ReadonlyArray<string> | undefined
}) {
  const [ran, jjRan] = yield* Effect.all(
    [
      processRun({
        spawner: input.spawner,
        command: 'git',
        args: ['--git-dir', input.gitDir, 'config', '--get', 'user.email'],
        timeout: '15 seconds',
        maxBytes: 16 * 1024,
      }),
      input.repo === undefined
        ? Effect.succeed({ ok: false } as const)
        : processRun({
            spawner: input.spawner,
            command: 'jj',
            args: ['--no-pager', '--color=never', '-R', input.repo, '--ignore-working-copy', 'config', 'get', 'user.email'],
            timeout: '15 seconds',
            maxBytes: 16 * 1024,
          }),
    ],
    { concurrency: 'unbounded' },
  )
  const fromConfig = ran.ok && ran.exitCode === 0 ? [ran.stdout.trim()] : []
  const fromJj = jjRan.ok && jjRan.exitCode === 0 ? [jjRan.stdout.trim()] : []

  return [...(input.configured ?? []), ...fromConfig, ...fromJj].map(email => email.trim().toLowerCase()).filter(email => email !== '')
})

/** One git command in a git store, its result with bounded output already captured. */
export const runGitIn = (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly args: ReadonlyArray<string>
  readonly timeout?: Duration.Input | undefined
  readonly maxBytes?: number | undefined
}): Effect.Effect<ProcessResult> =>
  processRun({
    spawner: input.spawner,
    command: 'git',
    args: ['--git-dir', input.gitDir, ...input.args],
    timeout: input.timeout,
    maxBytes: input.maxBytes,
  })

export const readGithubOrigin = Effect.fn('pull request origin')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly remote?: string | undefined
}) {
  const remote = input.remote ?? 'origin'
  const ran = yield* runGitIn({
    spawner: input.spawner,
    gitDir: input.gitDir,
    args: ['config', '--get', `remote.${remote}.url`],
    timeout: '15 seconds',
    maxBytes: 16 * 1024,
  })
  const url = ran.ok && ran.exitCode === 0 ? ran.stdout.trim() : ''
  if (url === '') return { _tag: 'Refused' as const, reason: `the queue repository's ${remote} remote could not be read` }
  const repository = parseGithubRemote(url)
  if (repository === undefined)
    return { _tag: 'Refused' as const, reason: `the queue repository's ${remote} (${withoutCredentials(url)}) is not a GitHub repository` }

  return { _tag: 'Ok' as const, repository }
})

export interface PullRequestAnswer {
  readonly ok: boolean
  readonly pr?: GhPullRequest
  readonly reason?: string
}

/** One gh command through the process service, its bounded output captured. */
export const runGh = (input: {
  readonly spawner: Spawner
  readonly args: ReadonlyArray<string>
  readonly timeout?: Duration.Input | undefined
  readonly maxBytes?: number | undefined
}): Effect.Effect<ProcessResult> => processRun({ spawner: input.spawner, command: 'gh', args: input.args, timeout: input.timeout, maxBytes: input.maxBytes })

/** One `gh pr view` read, asked three times 5 s apart with 20 s at most each. */
export const readPullRequest = Effect.fn('pull request gh read')(function* (input: {
  readonly spawner: Spawner
  readonly repository: GithubRepository
  readonly number: number
}): Effect.fn.Return<PullRequestAnswer> {
  let last: PullRequestAnswer = { ok: false, reason: 'gh pr view was not asked' }
  for (let attempt = 1; attempt <= ghAttempts; attempt++) {
    const ran = yield* processRun({
      spawner: input.spawner,
      command: 'gh',
      args: ghViewArgs(input.number, input.repository),
      timeout: ghAttemptTimeout,
      maxBytes: 256 * 1024,
    })
    if (!ran.ok) last = { ok: false, reason: ran.reason }
    else if (ran.exitCode !== 0)
      last = {
        ok: false,
        reason: `gh pr view exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}`,
      }
    else {
      const decoded = yield* Effect.result(decodeGhPullRequest(ran.stdout))
      if (decoded._tag === 'Success') return { ok: true, pr: decoded.success }
      last = { ok: false, reason: `gh pr view printed no readable pull request JSON: ${withoutCredentials(decoded.failure.message).slice(0, 300)}` }
    }
    if (attempt < ghAttempts) yield* Effect.sleep(ghRetryDelay)
  }

  return last
})

interface AtMark {
  readonly number: number
  readonly head: string
}

const verifyAtMarks = Effect.fn('pull request verify at marks')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly remote?: string | undefined
  readonly atMarks: ReadonlyArray<AtMark>
}): Effect.fn.Return<Option.Option<PullRequestRefusal>> {
  const remote = input.remote ?? 'origin'
  const origin = yield* readGithubOrigin({ spawner: input.spawner, gitDir: input.gitDir, remote })
  const first = input.atMarks[0]
  if (first === undefined) return Option.none()
  if (origin._tag === 'Refused')
    return Option.some(
      refusal({
        message: `GitHub did not say whether pull request #${String(first.number)} is ready, so nothing of it lands: ${origin.reason}.`,
        hint: `Set the ${remote} remote of the queue repository to the GitHub repository (\`git remote -v\` lists it), then enqueue again.`,
        atNumbers: [first.number],
        numbers: [first.number],
      }),
    )
  const { repository } = origin
  for (const mark of input.atMarks) {
    const answer = yield* readPullRequest({ spawner: input.spawner, repository, number: mark.number })
    if (!answer.ok || answer.pr === undefined)
      return Option.some(
        refusal({
          message: `GitHub did not say whether pull request #${String(mark.number)} is ready, so nothing of it lands: ${answer.reason ?? 'no answer'}.`,
          hint: `Run \`gh pr view ${String(mark.number)} --repo ${repoArgument(repository)}\` on this host until it answers, then enqueue again.`,
          atNumbers: [mark.number],
          numbers: [mark.number],
        }),
      )
    const pr = answer.pr
    if (pr.isDraft)
      return Option.some(
        refusal({
          message: `Pull request #${String(mark.number)} is still a draft, so nothing of it lands.`,
          hint: `Wait until its author marks it ready for review, then enqueue again.`,
          atNumbers: [mark.number],
          numbers: [mark.number],
        }),
      )
    if (pr.state.toUpperCase() === 'CLOSED')
      return Option.some(
        refusal({
          message: `Pull request #${String(mark.number)} was closed without being merged, so nothing of it lands.`,
          hint: `Ask its author to reopen it, then enqueue again.`,
          atNumbers: [mark.number],
          numbers: [mark.number],
        }),
      )
    if (pr.headRefOid.toLowerCase() !== mark.head)
      return Option.some(
        refusal({
          message: `Pull request #${String(mark.number)} has new commits: this line was made from ${mark.head.slice(0, 12)} and its head is now ${pr.headRefOid.slice(0, 12)}….`,
          hint: `Take the new commits, write \`Pull-Request: #${String(mark.number)} at <head>\` in the revision, then enqueue again.`,
          atNumbers: [mark.number],
          numbers: [mark.number],
        }),
      )
  }

  return Option.none()
})

/** Reads the commits `origin/<base>..<target>` and refuses when a mark, a mention or an author is not allowed. */
interface CheckGitPullRequestsInput {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly repo?: string | undefined
  readonly remote?: string | undefined
  readonly base: string
  readonly target: string
  readonly ownAuthors?: ReadonlyArray<string> | undefined
  readonly setting?: string | undefined
  readonly fetchBase?: boolean | undefined
  readonly skipIfAncestor?: boolean | undefined
}

type CommitReading =
  | { readonly _tag: 'Refused'; readonly refusal: PullRequestRefusal }
  | { readonly _tag: 'Ok'; readonly atMarks: ReadonlyArray<{ readonly number: number; readonly head: string }> }

const readCommitPart = Effect.fnUntraced(function* (input: CheckGitPullRequestsInput): Effect.fn.Return<CommitReading> {
  const setting = input.setting ?? settingName
  const remote = input.remote ?? 'origin'
  if (input.fetchBase === true) {
    const fetched = yield* processRun({
      spawner: input.spawner,
      command: 'git',
      args: ['--git-dir', input.gitDir, 'fetch', '-q', '--no-tags', remote, `+refs/heads/${input.base}:refs/remotes/${remote}/${input.base}`],
      timeout: '60 seconds',
      maxBytes: 64 * 1024,
    })
    if (!fetched.ok || fetched.exitCode !== 0)
      return {
        _tag: 'Refused',
        refusal: refusal({
          message: `The base ${input.base} could not be fetched, so nothing of it lands: ${fetched.ok ? `git fetch exited ${String(fetched.exitCode ?? '')}${said(fetched.stderr) === '' ? '' : `: ${said(fetched.stderr)}`}` : fetched.reason}.`,
          hint: `Run \`git fetch ${remote} ${input.base}\` in the queue repository, then enqueue again.`,
          fetchFailed: true,
        }),
      }
  }
  if (input.skipIfAncestor === true) {
    const ancestor = yield* processRun({
      spawner: input.spawner,
      command: 'git',
      args: ['--git-dir', input.gitDir, 'merge-base', '--is-ancestor', input.target, `refs/remotes/${remote}/${input.base}`],
      timeout: '20 seconds',
      maxBytes: 16 * 1024,
    })
    if (ancestor.ok && ancestor.exitCode === 0) return { _tag: 'Ok', atMarks: [] }
  }
  const read = yield* readLog({
    spawner: input.spawner,
    gitDir: input.gitDir,
    range: `refs/remotes/${remote}/${input.base}..${input.target}`,
    target: /^[0-9a-f]{12,64}$/iu.test(input.target) ? input.target.slice(0, 12) : input.target,
    base: input.base,
    remote,
  })
  if (read._tag === 'Refused') return { _tag: 'Refused', refusal: read.refusal }
  if (read.commits.length === 0) return { _tag: 'Ok', atMarks: [] }
  const own = yield* readOwnAddresses({ spawner: input.spawner, gitDir: input.gitDir, repo: input.repo, configured: input.ownAuthors })
  const reading = PullRequestMarks.read({ commits: read.commits, own, setting })
  const first = reading.refusals[0]
  if (first !== undefined) return { _tag: 'Refused', refusal: first }

  return { _tag: 'Ok', atMarks: reading.atMarks }
})

/**
 * Reads the commits above the base. When the base was not fetched yet and the first reading refuses or holds `at` marks,
 * the base is fetched and read once more: a refusal counts only from that second reading, and GitHub is asked only about
 * the marks still above the fetched base. A line with neither is read once and never fetches.
 */
export const checkGitPullRequests = Effect.fn('pull request check git')(function* (
  input: CheckGitPullRequestsInput,
): Effect.fn.Return<Option.Option<PullRequestRefusal>> {
  const first = yield* readCommitPart(input)
  const needsFetch = input.fetchBase !== true && (first._tag === 'Refused' || first.atMarks.length > 0)
  const reading = needsFetch ? yield* readCommitPart({ ...input, fetchBase: true }) : first
  if (reading._tag === 'Refused') return Option.some(reading.refusal)
  if (reading.atMarks.length === 0) return Option.none()

  return yield* verifyAtMarks({ spawner: input.spawner, gitDir: input.gitDir, remote: input.remote, atMarks: reading.atMarks })
})

/** Resolves the git store behind a jj or git checkout, or none when neither answers. */
export const gitDirAt = Effect.fn('pull request git dir at')(function* (input: { readonly spawner: Spawner; readonly repo: string }) {
  const fromJj = yield* gitStoreOf({ spawner: input.spawner, repo: input.repo })
  if (Option.isSome(fromJj)) return fromJj
  const fromGit = yield* processRun({
    spawner: input.spawner,
    command: 'git',
    args: ['-C', input.repo, 'rev-parse', '--absolute-git-dir'],
    timeout: '15 seconds',
    maxBytes: 16 * 1024,
  })
  if (fromGit.ok && fromGit.exitCode === 0 && fromGit.stdout.trim() !== '') return Option.some(fromGit.stdout.trim())

  return Option.none<string>()
})

const workspaceUnreadable = (path: string, reason: string, hint: string) => ({
  _tag: 'Refused' as const,
  refusal: refusal({
    message: `The commits of the thread workspace ${path} could not be read, so nothing of it lands: ${reason}.`,
    hint,
  }),
})

/** Reads a thread workspace's non-empty commits above its base and above the remote base, with full messages and authors. */
const readWorkspaceCommits = Effect.fn('pull request workspace commits')(function* (input: {
  readonly spawner: Spawner
  readonly path: string
  readonly vcs: 'jj' | 'git'
  readonly base: string
  readonly remote: string
}) {
  if (input.vcs === 'jj') {
    const listed = yield* processRun({
      spawner: input.spawner,
      command: 'jj',
      args: [
        '--no-pager',
        '--color=never',
        'log',
        '--no-graph',
        '-r',
        `((${input.base})..@) ~ ::present(${input.base}@${input.remote})`,
        '-T',
        'commit_id ++ "\\t" ++ if(empty, "empty", "content") ++ "\\n"',
      ],
      cwd: input.path,
      timeout: '30 seconds',
      maxBytes: 1024 * 1024,
    })
    if (!listed.ok || listed.exitCode !== 0)
      return workspaceUnreadable(
        input.path,
        listed.ok ? `jj log exited ${String(listed.exitCode ?? '')}${said(listed.stderr) === '' ? '' : `: ${said(listed.stderr)}`}` : listed.reason,
        `Run \`jj log -r '${input.base}..@'\` in ${input.path}, then enqueue again.`,
      )
    const ids = listed.stdout
      .split('\n')
      .map(line => line.split('\t'))
      .filter(parts => parts[1] === 'content')
      .map(parts => parts[0] ?? '')
      .filter(id => /^[0-9a-f]{40,64}$/u.test(id))
    const gitDir = yield* gitDirAt({ spawner: input.spawner, repo: input.path })
    if (Option.isNone(gitDir))
      return workspaceUnreadable(input.path, 'git could not name the repository behind it', `Run \`jj git root\` in ${input.path}, then enqueue again.`)
    if (ids.length === 0) return { _tag: 'Ok' as const, commits: [] satisfies ReadonlyArray<PullRequestCommit>, gitDir: gitDir.value }
    const ran = yield* processRun({
      spawner: input.spawner,
      command: 'git',
      args: ['--git-dir', gitDir.value, 'log', '--no-walk=unsorted', `--format=${logFormat}`, ...ids],
      timeout: '30 seconds',
      maxBytes: 4 * 1024 * 1024,
    })
    if (!ran.ok || ran.exitCode !== 0)
      return workspaceUnreadable(
        input.path,
        ran.ok ? `git log exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}` : ran.reason,
        `Run \`git log\` in ${input.path}, then enqueue again.`,
      )
    const commits = ran.stdout.trim() === '' ? [] : parseLogText(ran.stdout)
    if (commits === undefined || commits.length !== ids.length)
      return workspaceUnreadable(input.path, 'git log did not answer for every commit above the base', `Run \`git log\` in ${input.path}, then enqueue again.`)
    return { _tag: 'Ok' as const, commits, gitDir: gitDir.value }
  }
  const gitDir = yield* gitDirAt({ spawner: input.spawner, repo: input.path })
  if (Option.isNone(gitDir))
    return workspaceUnreadable(
      input.path,
      'git could not name the repository behind it',
      `Run \`git rev-parse --absolute-git-dir\` in ${input.path}, then enqueue again.`,
    )
  const remoteRef = `refs/remotes/${input.remote}/${input.base}`
  const remoteBase = yield* processRun({
    spawner: input.spawner,
    command: 'git',
    args: ['--git-dir', gitDir.value, 'rev-parse', '--verify', '-q', remoteRef],
    timeout: '20 seconds',
    maxBytes: 16 * 1024,
  })
  const onRemoteBase = remoteBase.ok && remoteBase.exitCode === 0
  const ran = yield* processRun({
    spawner: input.spawner,
    command: 'git',
    args: ['--git-dir', gitDir.value, 'log', `--format=${logFormat}`, `refs/heads/${input.base}..HEAD`, ...(onRemoteBase ? [`^${remoteRef}`] : [])],
    timeout: '30 seconds',
    maxBytes: 4 * 1024 * 1024,
  })
  if (!ran.ok || ran.exitCode !== 0)
    return workspaceUnreadable(
      input.path,
      ran.ok ? `git log exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}` : ran.reason,
      `Run \`git log ${input.base}..HEAD\` in ${input.path}, then enqueue again.`,
    )
  const commits = ran.stdout.trim() === '' ? [] : parseLogText(ran.stdout)
  if (commits === undefined)
    return workspaceUnreadable(
      input.path,
      'git log printed something this code cannot read',
      `Run \`git log ${input.base}..HEAD\` in ${input.path}, then enqueue again.`,
    )

  return { _tag: 'Ok' as const, commits, gitDir: gitDir.value }
})

/** The thread workspace check, before the entry exists or a hand-over pushes it. */
export const checkWorkspacePullRequests = Effect.fn('pull request check workspace')(function* (input: {
  readonly spawner: Spawner
  readonly path: string
  readonly vcs: 'jj' | 'git'
  readonly base: string
  readonly description?: string | undefined
  readonly ownAuthors?: ReadonlyArray<string> | undefined
  readonly setting?: string | undefined
  readonly remote?: string | undefined
  readonly extraText?: string | undefined
}): Effect.fn.Return<Option.Option<PullRequestRefusal>> {
  const read = yield* readWorkspaceCommits({ spawner: input.spawner, path: input.path, vcs: input.vcs, base: input.base, remote: input.remote ?? 'origin' })
  if (read._tag === 'Refused') return Option.some(read.refusal)
  const own = yield* readOwnAddresses({ spawner: input.spawner, gitDir: read.gitDir, repo: input.path, configured: input.ownAuthors })
  const setting = input.setting ?? settingName
  const extra = [input.description, input.extraText].filter((text): text is string => text !== undefined && text.trim() !== '')
  const commits: ReadonlyArray<PullRequestCommit> = [
    ...read.commits,
    ...extra.map(text => ({
      commit: 'the given description',
      parents: [],
      authorName: '',
      authorEmail: own[0] ?? '',
      text,
    })),
  ]
  if (commits.length === 0) return Option.none()
  const reading = PullRequestMarks.read({ commits, own, setting })
  const first = reading.refusals[0]
  if (first !== undefined) return Option.some(first)
  if (reading.atMarks.length === 0) return Option.none()
  return yield* verifyAtMarks({ spawner: input.spawner, gitDir: read.gitDir, remote: input.remote, atMarks: reading.atMarks })
})

/** Carries `refusal` as the detail a ledger row or a refusal note shows: its text, then its next step. */
export const refusalDetail = (value: PullRequestRefusal) => `${value.message} Next step: ${value.hint}`

/** Reads one branch's commits `origin/<base>..origin/<branch>` in the push repository, none when the read fails. */
export const readBranchCommits = Effect.fn('pull request branch commits')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly base: string
  readonly branch: string
  readonly remote?: string | undefined
}): Effect.fn.Return<Option.Option<ReadonlyArray<PullRequestCommit>>> {
  const remote = input.remote ?? 'origin'
  const ran = yield* runGitIn({
    spawner: input.spawner,
    gitDir: input.gitDir,
    args: ['log', `--format=${logFormat}`, `refs/remotes/${remote}/${input.base}..refs/remotes/${remote}/${input.branch}`],
    timeout: '30 seconds',
    maxBytes: 4 * 1024 * 1024,
  })
  if (!ran.ok || ran.exitCode !== 0) return Option.none()
  if (ran.stdout.trim() === '') return Option.some([])
  const parsed = parseLogText(ran.stdout)

  return parsed === undefined ? Option.none() : Option.some(parsed)
})
