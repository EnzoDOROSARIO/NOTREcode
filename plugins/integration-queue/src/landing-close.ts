import { withoutCredentials } from '@notrecode/host/github-cli'
import { repoArgument } from '@notrecode/workspace/github-pull-request'
import { Context, type Duration, Effect, Option, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import type { LandingClosePullRequestAnswer } from './contracts.ts'
import { LandingPullRequestRefused } from './contracts.ts'
import { PullRequestMarks } from './pull-request-mark.ts'
import { gitDirAt, parseLogText, readGithubOrigin, readPullRequest, runGh, runGitIn } from './pull-request-check.ts'

/**
 * `landing.closePullRequest`: a pull request is closed only once every commit of `refs/pull/<n>/head` is proven
 * covered (on the base, the same patch on the base, a merge whose tree is exactly the merge-tree of its parents, named
 * in `landedAs` with a commit on the base carrying this pull request's mark, or named in `leftOut` with a reason).
 * Without `confirm: true` it previews and changes nothing; with it, it reads the pull request once more and closes it
 * only while it is still ready at the same head.
 */

type Spawner = Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>

interface CloseRequest {
  readonly number: number
  readonly landedAs?: ReadonlyArray<{ readonly commit: string; readonly as: string }> | undefined
  readonly leftOut?: ReadonlyArray<{ readonly commit: string; readonly reason: string }> | undefined
  readonly confirm?: boolean | undefined
}

const short = (commit: string) => (/^[0-9a-f]{7,64}$/iu.test(commit) ? commit.slice(0, 12) : commit)

const fail = (message: string, hint: string) => Effect.fail(new LandingPullRequestRefused({ message, hint }))

const said = (text: string) => withoutCredentials(text.trim()).split('\n').at(-1)?.trim().slice(0, 300) ?? ''

const gitText = Effect.fn('close pull request git')(function* (input: {
  readonly spawner: Spawner
  readonly gitDir: string
  readonly args: ReadonlyArray<string>
  readonly timeout?: Duration.Input | undefined
}) {
  const ran = yield* runGitIn({
    spawner: input.spawner,
    gitDir: input.gitDir,
    args: input.args,
    timeout: input.timeout ?? '30 seconds',
    maxBytes: 4 * 1024 * 1024,
  })
  if (!ran.ok) return { _tag: 'Failed' as const, reason: ran.reason }
  if (ran.exitCode !== 0)
    return {
      _tag: 'Failed' as const,
      reason: `git ${input.args[0] ?? ''} exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}`,
    }

  return { _tag: 'Ok' as const, stdout: ran.stdout }
})

const revParse = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, name: string) {
  const ran = yield* gitText({ spawner, gitDir, args: ['rev-parse', '--verify', name] })

  return ran._tag === 'Ok' ? ran.stdout.trim() : ''
})

/** The patch ids of every non-merge commit in `range`, streamed from `git log -p` into `git patch-id`, with a time limit. */
const basePatchIds = Effect.fnUntraced(function* (
  spawner: Spawner,
  gitDir: string,
  range: string,
): Effect.fn.Return<{ readonly _tag: 'Ok'; readonly ids: ReadonlySet<string> } | { readonly _tag: 'TimedOut' } | { readonly _tag: 'Failed' }> {
  const collected = Effect.scoped(
    Effect.gen(function* () {
      const log = yield* spawner.spawn(
        ChildProcess.make('git', ['--git-dir', gitDir, 'log', '--no-merges', '--format=commit %H', '-p', range], { stdin: 'ignore' }),
      )
      const logError = Stream.mkString(Stream.decodeText(log.stderr))
      const patch = yield* spawner.spawn(ChildProcess.make('git', ['--git-dir', gitDir, 'patch-id', '--stable'], { stdin: log.stdout }))
      const patchError = Stream.mkString(Stream.decodeText(patch.stderr))
      const [out, code, logCode] = yield* Effect.all([Stream.mkString(Stream.decodeText(patch.stdout)), patch.exitCode, log.exitCode, logError, patchError], {
        concurrency: 'unbounded',
      })
      if (Number(code) !== 0 || Number(logCode) !== 0) return undefined
      const ids = new Set<string>()
      for (const line of out.split('\n')) {
        const [patchId] = line.trim().split(/\s+/u)
        if (patchId !== undefined && patchId !== '') ids.add(patchId)
      }

      return ids
    }),
  ).pipe(Effect.orElseSucceed(() => undefined))
  const timed = yield* Effect.timeoutOption(collected, '60 seconds')
  if (Option.isNone(timed)) return { _tag: 'TimedOut' as const }
  if (timed.value === undefined) return { _tag: 'Failed' as const }

  return { _tag: 'Ok' as const, ids: timed.value }
})

const patchIdOfCommit = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, commit: string): Effect.fn.Return<string> {
  const collected = Effect.scoped(
    Effect.gen(function* () {
      const diff = yield* spawner.spawn(
        ChildProcess.make('git', ['--git-dir', gitDir, 'diff-tree', '--root', '--no-commit-id', '-p', '-r', commit], { stdin: 'ignore' }),
      )
      const diffError = Stream.mkString(Stream.decodeText(diff.stderr))
      const patch = yield* spawner.spawn(ChildProcess.make('git', ['--git-dir', gitDir, 'patch-id', '--stable'], { stdin: diff.stdout }))
      const patchError = Stream.mkString(Stream.decodeText(patch.stderr))
      const [out, code, diffCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(patch.stdout)), patch.exitCode, diff.exitCode, diffError, patchError],
        { concurrency: 'unbounded' },
      )
      if (Number(code) !== 0 || Number(diffCode) !== 0) return ''

      return out.split('\n')[0]?.trim().split(/\s+/u)[0] ?? ''
    }),
  ).pipe(Effect.orElseSucceed(() => ''))

  return yield* collected
})

const isAncestor = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, ancestor: string, descendant: string) {
  const ran = yield* runGitIn({ spawner, gitDir, args: ['merge-base', '--is-ancestor', ancestor, descendant], timeout: '30 seconds', maxBytes: 16 * 1024 })

  return ran.ok && ran.exitCode === 0
})

const fetchRef = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, remote: string, refspec: string) {
  const ran = yield* runGitIn({ spawner, gitDir, args: ['fetch', '-q', '--no-tags', remote, refspec], timeout: '60 seconds', maxBytes: 64 * 1024 })
  if (!ran.ok) return { _tag: 'Failed' as const, reason: ran.reason }
  if (ran.exitCode !== 0)
    return {
      _tag: 'Failed' as const,
      reason: `git fetch exited ${String(ran.exitCode ?? '')}${said(ran.stderr) === '' ? '' : `: ${said(ran.stderr)}`}`,
    }

  return { _tag: 'Ok' as const }
})

const mergeTreeTree = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, first: string, second: string) {
  const ran = yield* runGitIn({ spawner, gitDir, args: ['merge-tree', '--write-tree', first, second], timeout: '30 seconds', maxBytes: 64 * 1024 })
  if (!ran.ok || ran.exitCode !== 0) return ''

  return ran.stdout.trim().split('\n')[0]?.trim() ?? ''
})

interface Coverage {
  readonly commit: string
  readonly coveredBy: 'same-patch' | 'merge' | 'landedAs' | 'leftOut'
  readonly as?: string
  readonly reason?: string
}

const readHeadMessage = Effect.fnUntraced(function* (spawner: Spawner, gitDir: string, commit: string) {
  const ran = yield* gitText({ spawner, gitDir, args: ['show', '-s', '--format=%B', commit] })

  return ran._tag === 'Ok' ? ran.stdout : undefined
})

export const closePullRequest = Effect.fn('fleet landing close pull request')(function* (input: {
  readonly spawner: Spawner
  readonly repo: string
  readonly base: string
  readonly remote?: string | undefined
  readonly request: CloseRequest
}): Effect.fn.Return<LandingClosePullRequestAnswer, LandingPullRequestRefused> {
  const { request } = input
  const remote = input.remote ?? 'origin'
  const gitDir = yield* gitDirAt({ spawner: input.spawner, repo: input.repo })
  if (gitDir._tag === 'None')
    return yield* fail(
      `The queue repository ${input.repo} has no git store to read pull request #${String(request.number)}, so it was not closed.`,
      `Check that git answers in ${input.repo} (set \`integration-queue.fleet.repo\` to the queue checkout), then try again.`,
    )
  const directory = gitDir.value
  const origin = yield* readGithubOrigin({ spawner: input.spawner, gitDir: directory, remote })
  if (origin._tag === 'Refused')
    return yield* fail(
      `GitHub did not say whether pull request #${String(request.number)} can be closed, so it was not closed: ${origin.reason}.`,
      `Point the queue repository's ${remote} remote at the GitHub repository (\`git remote -v\` lists it), then try again.`,
    )
  const { repository } = origin
  const repo = repoArgument(repository)
  const number = request.number

  const read = yield* readPullRequest({ spawner: input.spawner, repository, number })
  if (!read.ok || read.pr === undefined)
    return yield* fail(
      `GitHub did not say whether pull request #${String(number)} can be closed, so it was not closed: ${read.reason ?? 'no answer'}.`,
      `Run \`gh pr view ${String(number)} --repo ${repo}\` on this host until it answers, then try again.`,
    )
  const pull = read.pr
  if (pull.isDraft)
    return yield* fail(
      `Pull request #${String(number)} is still a draft, so it was not closed.`,
      `Wait until its author marks it ready for review, then close it again.`,
    )
  const state = pull.state.toUpperCase()
  if (state === 'CLOSED')
    return yield* fail(
      `Pull request #${String(number)} is already closed, so there is nothing to close.`,
      `Read it with \`gh pr view ${String(number)} --repo ${repo}\`; nothing was changed.`,
    )
  if (state === 'MERGED')
    return yield* fail(
      `Pull request #${String(number)} is already merged, so there is nothing to close.`,
      `Read it with \`gh pr view ${String(number)} --repo ${repo}\`; nothing was changed.`,
    )
  if (state !== 'OPEN')
    return yield* fail(
      `Pull request #${String(number)} is ${pull.state.toLowerCase()}, so it was not closed.`,
      `Read it with \`gh pr view ${String(number)} --repo ${repo}\`; nothing was changed.`,
    )
  const head = pull.headRefOid.toLowerCase()

  const baseFetched = yield* fetchRef(input.spawner, directory, remote, `+refs/heads/${input.base}:refs/remotes/${remote}/${input.base}`)
  if (baseFetched._tag === 'Failed')
    return yield* fail(
      `The base ${input.base} could not be fetched, so pull request #${String(number)} was not closed: ${baseFetched.reason}.`,
      `Run \`git fetch ${remote} ${input.base}\` in the queue repository, then try again.`,
    )
  const privateRef = `refs/landq/pull/${String(number)}`
  const fetched = yield* fetchRef(input.spawner, directory, remote, `+refs/pull/${String(number)}/head:${privateRef}`)
  if (fetched._tag === 'Failed')
    return yield* fail(
      `The commits of pull request #${String(number)} could not be fetched, so it was not closed: ${fetched.reason}.`,
      `Run \`git fetch ${remote} refs/pull/${String(number)}/head\` in the queue repository, then try again.`,
    )
  const fetchedHead = yield* revParse(input.spawner, directory, privateRef)
  if (fetchedHead === '')
    return yield* fail(
      `Pull request #${String(number)} has no head commit in the queue repository, so it was not closed.`,
      `Run \`git fetch ${remote} refs/pull/${String(number)}/head\` in the queue repository, then try again.`,
    )
  if (fetchedHead.toLowerCase() !== head)
    return yield* fail(
      `Pull request #${String(number)} has new commits: GitHub says its head is ${short(head)} and \`refs/pull/${String(number)}/head\` is ${short(fetchedHead)}.`,
      `Wait for GitHub to catch up, then try again.`,
    )

  const baseRef = `refs/remotes/${remote}/${input.base}`
  const logged = yield* gitText({
    spawner: input.spawner,
    gitDir: directory,
    args: ['log', '--format=%H%x00%P%x00%an%x00%ae%x00%B%x00', `${baseRef}..${privateRef}`],
  })
  if (logged._tag === 'Failed')
    return yield* fail(
      `The commits of pull request #${String(number)} could not be read, so it was not closed: ${logged.reason}.`,
      `Run \`git log ${baseRef}..refs/pull/${String(number)}/head\` in the queue repository, then try again.`,
    )
  const commits = logged.stdout.trim() === '' ? [] : parseLogText(logged.stdout)
  if (commits === undefined)
    return yield* fail(
      `The commits of pull request #${String(number)} could not be read, so it was not closed: git log printed something this code cannot read.`,
      `Run \`git log ${baseRef}..refs/pull/${String(number)}/head\` in the queue repository, then try again.`,
    )
  const resolveInPull = (name: string) => {
    const wanted = name.toLowerCase()
    const exact = commits.find(commit => commit.commit === wanted)
    if (exact !== undefined) return exact.commit
    const matches = commits.filter(commit => commit.commit.startsWith(wanted))
    if (matches.length === 1) return matches[0]?.commit ?? ''
    return undefined
  }

  const mergeBase = yield* gitText({ spawner: input.spawner, gitDir: directory, args: ['merge-base', baseRef, privateRef] })
  const basePatches =
    mergeBase._tag === 'Failed' || mergeBase.stdout.trim() === ''
      ? ({ _tag: 'Failed' } as const)
      : yield* basePatchIds(input.spawner, directory, `${mergeBase.stdout.trim()}..${baseRef}`)
  if (basePatches._tag !== 'Ok')
    return yield* fail(
      `The commits of pull request #${String(number)} could not be compared with ${input.base}, so it was not closed: ${basePatches._tag === 'TimedOut' ? 'git log or git patch-id timed out' : 'git log or git patch-id failed'}.`,
      `Run \`git log -p ${baseRef}\` in the queue repository, then try again.`,
    )

  const landed = new Map<string, { readonly as: string }>()
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each entry is validated in order and the first refusal names its commit
  for (const entry of request.landedAs ?? []) {
    const commit = resolveInPull(entry.commit)
    if (commit === undefined)
      return yield* fail(
        `Pull request #${String(number)} does not contain the commit ${entry.commit} named in landedAs.`,
        `Name a commit of the pull request, read from \`refs/pull/${String(number)}/head\`, or leave it out.`,
      )
    const as = yield* revParse(input.spawner, directory, entry.as)
    if (as === '' || !(yield* isAncestor(input.spawner, directory, as, baseRef)))
      return yield* fail(
        `The commit ${entry.as} named in landedAs for pull request #${String(number)} is not on ${input.base}.`,
        `Name a commit on ${input.base} that holds it (\`git log ${remote}/${input.base}\`), then try again.`,
      )
    const message = yield* readHeadMessage(input.spawner, directory, as)
    if (message === undefined)
      return yield* fail(
        `The commit ${short(as)} named in landedAs for pull request #${String(number)} could not be read.`,
        `Check that the commit exists in the queue repository, then try again.`,
      )
    const marks = PullRequestMarks.read({
      commits: [{ commit: as, parents: [], authorName: '', authorEmail: 'own', text: message }],
      own: ['own'],
    }).marks
    const carried = marks.some(located => {
      if (located.mark.kind !== 'at' || located.mark.number !== number) return false
      const marked = located.mark.head

      return marked === head || commits.some(commit => commit.commit === marked)
    })
    if (!carried)
      return yield* fail(
        `The commit ${short(as)} named in landedAs for pull request #${String(number)} does not carry \`Pull-Request: #${String(number)} at ${short(head)}\`.`,
        `Name the commit on ${input.base} that carries the mark of pull request #${String(number)} at ${short(head)}, or land it first.`,
      )
    landed.set(commit, { as })
  }
  const left = new Map<string, { readonly reason: string }>()
  for (const entry of request.leftOut ?? []) {
    const reason = entry.reason.trim()
    if (reason === '')
      return yield* fail(
        `A leftOut reason must hold non-blank text, and the commit ${entry.commit} of pull request #${String(number)} names none.`,
        `Say why the commit was left out in \`leftOut\`, then try again.`,
      )
    const commit = resolveInPull(entry.commit)
    if (commit === undefined)
      return yield* fail(
        `Pull request #${String(number)} does not contain the commit ${entry.commit} named in leftOut.`,
        `Name a commit of the pull request, read from \`refs/pull/${String(number)}/head\`, or leave it out.`,
      )
    left.set(commit, { reason })
  }

  const coverage: Array<Coverage> = []
  const missing: Array<string> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each commit is checked in log order and its coverage recorded in that order
  for (const commit of commits) {
    const landedEntry = landed.get(commit.commit)
    if (landedEntry !== undefined) {
      coverage.push({ commit: commit.commit, coveredBy: 'landedAs', as: landedEntry.as })
      continue
    }
    const leftEntry = left.get(commit.commit)
    if (leftEntry !== undefined) {
      coverage.push({ commit: commit.commit, coveredBy: 'leftOut', reason: leftEntry.reason })
      continue
    }
    if (commit.parents.length <= 1) {
      const patchId = yield* patchIdOfCommit(input.spawner, directory, commit.commit)
      if (patchId !== '' && basePatches.ids.has(patchId)) {
        coverage.push({ commit: commit.commit, coveredBy: 'same-patch' })
        continue
      }
    }
    if (commit.parents.length > 1) {
      const [first, second] = commit.parents
      if (first !== undefined && second !== undefined) {
        const mergedTree = yield* mergeTreeTree(input.spawner, directory, first, second)
        const ownTree = yield* revParse(input.spawner, directory, `${commit.commit}^{tree}`)
        if (mergedTree !== '' && ownTree !== '' && mergedTree === ownTree) {
          coverage.push({ commit: commit.commit, coveredBy: 'merge' })
          continue
        }
      }
    }
    missing.push(commit.commit)
  }
  if (missing.length > 0) {
    const named = missing.map(short).join(', ')
    return yield* fail(
      `Pull request #${String(number)} has commits neither on the base, in landedAs nor in leftOut: ${named}.`,
      `Land them, or name each in \`landedAs\` with the commit on ${input.base} that carries \`Pull-Request: #${String(number)} at ${short(head)}\`, or in \`leftOut\` with why it was left out, then try again.`,
    )
  }

  if (request.confirm !== true) return { number, head, action: 'preview', commits: coverage }

  const again = yield* readPullRequest({ spawner: input.spawner, repository, number })
  if (!again.ok || again.pr === undefined)
    return yield* fail(
      `GitHub did not say whether pull request #${String(number)} can be closed, so it was not closed: ${again.reason ?? 'no answer'}.`,
      `Run \`gh pr view ${String(number)} --repo ${repo}\` on this host until it answers, then try again.`,
    )
  const second = again.pr
  if (second.isDraft)
    return yield* fail(
      `Pull request #${String(number)} is still a draft, so it was not closed.`,
      `Wait until its author marks it ready for review, then close it again.`,
    )
  const secondState = second.state.toUpperCase()
  if (secondState === 'CLOSED')
    return yield* fail(
      `Pull request #${String(number)} is already closed, so there is nothing to close.`,
      `Read it with \`gh pr view ${String(number)} --repo ${repo}\`; nothing was changed.`,
    )
  if (secondState === 'MERGED')
    return yield* fail(
      `Pull request #${String(number)} is already merged, so there is nothing to close.`,
      `Read it with \`gh pr view ${String(number)} --repo ${repo}\`; nothing was changed.`,
    )
  if (second.headRefOid.toLowerCase() !== head)
    return yield* fail(
      `Pull request #${String(number)} has new commits: it was at ${short(head)} when previewed and its head is now ${short(second.headRefOid)}.`,
      `Read it again without \`confirm\`, then close it once every commit is covered.`,
    )

  const closed = yield* runGh({ spawner: input.spawner, args: ['pr', 'close', String(number), '--repo', repo], timeout: '60 seconds', maxBytes: 64 * 1024 })
  if (!closed.ok)
    return yield* fail(
      `GitHub did not close pull request #${String(number)}: ${closed.reason}.`,
      `Run \`gh pr close ${String(number)} --repo ${repo}\` on this host, then try again.`,
    )
  if (closed.exitCode !== 0)
    return yield* fail(
      `GitHub did not close pull request #${String(number)}: gh pr close exited ${String(closed.exitCode ?? '')}${said(closed.stderr) === '' ? '' : `: ${said(closed.stderr)}`}.`,
      `Run \`gh pr close ${String(number)} --repo ${repo}\` on this host, then try again.`,
    )

  return { number, head, action: 'closed', commits: coverage }
})
