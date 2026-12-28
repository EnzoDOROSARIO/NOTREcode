import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Option, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { checkGitPullRequests, gitDirAt } from '@notrecode/integration-queue/pull-request-check'
import { hostOwnAuthors } from './conf.ts'

/**
 * `node tooling/land-queue/publish.ts --expect <main sha> --candidate <tip>` — the one conditional publisher every writer
 * that is not the queue runs (refusal-2pct M4): the lead, a wave, a fix. It is a compare-and-swap on main's tip, never a
 * push and hope: fetch origin/main, publish only while the tip is still the exact parent the candidate was verified
 * against, prove the push by reading the remote again, and never force.
 *
 * The queue's own lane already re-gates on a moved main (`test/fleet-push.test.ts`); this is the same rule for the
 * writers that publish by hand, so a stale worker cannot land on a main it did not verify.
 *
 *   --expect <sha>      required: the main sha the candidate's gate ran against (`git rev-parse origin/main` after fetch)
 *   --candidate <rev>   the verified commit to publish (default `HEAD`)
 *   --repo <dir>        a clone holding both commits (default `.`)
 *   --remote <name>     default `origin`
 *   --dry-run           shadow: say what would happen, push nothing
 *
 * Exit: 0 published (or would-publish), 3 the tip moved (`drift`), 4 origin unreadable (`unknown`), 5 the candidate does
 * not contain the expected parent (`not-fast-forward`), 6 the push was refused, 7 pushed but the remote does not read
 * back the candidate (`unproven`), 8 the pull request or author rules refused the candidate (`pull-request`).
 */

export type PublishVerdict = 'published' | 'would-publish' | 'drift' | 'not-fast-forward' | 'unknown' | 'push-refused' | 'unproven' | 'pull-request'

export interface PublishOutcome {
  readonly verdict: PublishVerdict
  /** The exact parent the candidate was verified against. */
  readonly expected: string
  /** What origin/main read on the fetch this decision was made on (empty when origin was unreadable). */
  readonly tip: string
  readonly candidate: string
  /** One line a writer acts on, never a bare exit code. */
  readonly detail: string
}

const publishExitCodes = {
  published: 0,
  'would-publish': 0,
  drift: 3,
  unknown: 4,
  'not-fast-forward': 5,
  'push-refused': 6,
  unproven: 7,
  'pull-request': 8,
} as const satisfies Record<PublishVerdict, number>

export const publishConditionally = Effect.fn('land-queue publish')(function* (input: {
  readonly repo: string
  readonly expected: string
  readonly candidate: string
  readonly remote?: string | undefined
  readonly dryRun?: boolean | undefined
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const remote = input.remote ?? 'origin'
  const git = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd: input.repo, stdin: 'ignore', stderr: 'ignore' }))
      const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      const code = yield* handle.exitCode

      return { ok: code === 0, text: text.trim() }
    }).pipe(
      Effect.scoped,
      Effect.orElseSucceed(() => ({ ok: false, text: '' })),
    )
  const outcome = (verdict: PublishVerdict, tip: string, candidate: string, detail: string): PublishOutcome => ({
    verdict,
    expected: input.expected,
    tip,
    candidate,
    detail,
  })
  const rev = (name: string) => git(['rev-parse', '--verify', '--quiet', name]).pipe(Effect.map(result => result.text))
  const fetched = Effect.gen(function* () {
    if (!(yield* git(['fetch', '-q', '--no-tags', remote, 'main'])).ok) return { ok: false, tip: '' }
    const tip = yield* rev('FETCH_HEAD')

    return { ok: tip !== '', tip }
  })

  const candidate = yield* rev(input.candidate)
  if (candidate === '') {
    return outcome('unknown', '', input.candidate, `cannot read the candidate ${input.candidate} in ${input.repo}; nothing was pushed`)
  }
  const before = yield* fetched
  if (!before.ok) {
    return outcome('unknown', '', candidate, `cannot fetch ${remote}/main in ${input.repo}; nothing was pushed, never force`)
  }
  if (before.tip !== input.expected) {
    return outcome(
      'drift',
      before.tip,
      candidate,
      `origin/main moved: expected ${input.expected}, it is ${before.tip}; rebase ${candidate.slice(0, 12)} onto it and gate again`,
    )
  }
  if (!(yield* git(['merge-base', '--is-ancestor', input.expected, candidate])).ok) {
    return outcome(
      'not-fast-forward',
      before.tip,
      candidate,
      `${candidate.slice(0, 12)} does not contain ${input.expected.slice(0, 12)}; rebase onto origin/main and gate again`,
    )
  }
  if (input.dryRun === true) {
    return outcome('would-publish', before.tip, candidate, `a real run would push ${candidate.slice(0, 12)} on ${before.tip.slice(0, 12)}; nothing was pushed`)
  }
  const gitDir = yield* gitDirAt({ spawner, repo: input.repo })
  if (Option.isNone(gitDir)) {
    return outcome('unknown', before.tip, candidate, `cannot read the git store of ${input.repo}; nothing was pushed`)
  }
  const refused = yield* checkGitPullRequests({
    spawner,
    gitDir: gitDir.value,
    repo: input.repo,
    base: 'main',
    target: candidate,
    ownAuthors: yield* hostOwnAuthors(input.repo),
    setting: 'own_authors',
    fetchBase: true,
    skipIfAncestor: true,
  })
  if (Option.isSome(refused)) {
    return outcome('pull-request', before.tip, candidate, `${refused.value.message} Next step: ${refused.value.hint}`)
  }
  if (!(yield* git(['push', '-q', remote, `${candidate}:refs/heads/main`])).ok) {
    return outcome(
      'push-refused',
      before.tip,
      candidate,
      `${remote} refused the fast-forward from ${before.tip.slice(0, 12)} to ${candidate.slice(0, 12)}; fetch, gate and publish again`,
    )
  }
  const after = yield* fetched
  if (!after.ok || after.tip !== candidate) {
    return outcome(
      'unproven',
      after.tip,
      candidate,
      `pushed ${candidate.slice(0, 12)} but ${remote}/main reads ${after.tip === '' ? 'nothing' : after.tip.slice(0, 12)}; fetch and check by hand`,
    )
  }

  return outcome('published', after.tip, candidate, `origin/main is now ${candidate.slice(0, 12)}`)
})

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)

  return index === -1 ? undefined : args[index + 1]
}

const label = (verdict: PublishVerdict) => verdict.toUpperCase()

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const expected = flag(args, 'expect')
  if (expected === undefined || expected.trim() === '') {
    process.exitCode = 2
    return yield* Console.error(
      'publish: --expect <main sha> is required: the sha `git rev-parse origin/main` reads after a fetch, the parent the candidate was gated against.\n' +
        'usage: node tooling/land-queue/publish.ts --expect <main sha> [--candidate <rev>] [--repo <dir>] [--remote origin] [--dry-run]',
    )
  }
  const outcome = yield* publishConditionally({
    repo: flag(args, 'repo') ?? '.',
    expected: expected.trim(),
    candidate: flag(args, 'candidate') ?? 'HEAD',
    remote: flag(args, 'remote'),
    dryRun: args.includes('--dry-run'),
  })
  process.exitCode = publishExitCodes[outcome.verdict]

  return yield* Console.log(`publish: ${label(outcome.verdict)} ${outcome.detail}`)
})

if (import.meta.main) NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
