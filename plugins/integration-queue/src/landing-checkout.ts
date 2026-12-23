import { ToCompletion } from '@notrecode/kernel/command-to-completion'
import { Effect, Option } from 'effect'
import { backgroundHook } from './landing-detach.ts'
import { capture } from './landing-host-steps.ts'

/**
 * The consumer's own checkout (the tree `landq.sh run` starts node from) against main@origin. The landers are kept on
 * main's land-git.sh by the auto-deploy; this keeps the consumer on main's code the same way, so a fix to the queue is
 * live after the next batch instead of after someone restarts the consumer by hand.
 */
export interface CheckoutMove {
  readonly from: string
  readonly to: string
  /** The queue's own code or a package it runs with changed, or nobody can tell: no new batch starts until the checkout moved. */
  readonly drain: boolean
  /** The first changed file the move is for, or why it is unknown. */
  readonly changed: string
}

/**
 * The files whose change holds new batches back. Of the rest the consumer runs (what the queue merely imports from other
 * packages), an older copy lands lines as well as it did a minute before: the lanes go on, and the checkout moves when
 * both happen to be idle.
 */
const drains = (path: string) => ['plugins/integration-queue/', 'tooling/land-queue/', 'tooling/land-line/'].some(own => path.startsWith(own))

const lockfile = 'pnpm-lock.yaml'

const lastLine = (text: string) => text.trim().split('\n').at(-1) ?? ''

/**
 * Made once, when the consumer starts: main is compared with the commit the checkout had then, the code this process runs.
 * Compared with the checkout's commit now, a checkout somebody moved by hand read as up to date, and the consumer kept
 * its old code (2026-12-23, the first landing with files left for after its push).
 */
export const makeConsumerCheckout = Effect.fn('consumer checkout')(function* (input: { readonly checkout: string }) {
  const git = (argv: ReadonlyArray<string>) => capture('git', ['-C', input.checkout, ...argv])
  const jj = (argv: ReadonlyArray<string>) => capture('jj', ['-R', input.checkout, ...argv])
  // A jj workspace's commit is @- (its @ is the empty working-copy commit); a plain git checkout's is HEAD.
  const isJj = Effect.map(jj(['--ignore-working-copy', 'root']), ran => ran.ok)
  const head = Effect.gen(function* () {
    const ran = (yield* isJj) ? yield* jj(['--ignore-working-copy', 'log', '--no-graph', '-r', '@-', '-T', 'commit_id']) : yield* git(['rev-parse', 'HEAD'])

    return ran.ok ? lastLine(ran.output) : ''
  })

  let running = yield* head
  // The last main that changed nothing this process runs: read each minute, it is fetched and compared once.
  let unrelated = ''
  let runs: Option.Option<{ readonly at: string; readonly paths: ReadonlyArray<string> }> = Option.none()
  /**
   * What the consumer runs, as the checkout's `tooling/land-queue/consumer-runs.ts` lists it; none when it cannot say. A
   * checkout moved by hand lists its own commit's files. That still finds a change: a file only the older list has left
   * it because a file in both lists stopped importing it.
   */
  const runsAt = Effect.fnUntraced(function* (at: string) {
    if (Option.isSome(runs) && runs.value.at === at) return Option.some(runs.value.paths)
    const listed = yield* capture('node', [`${input.checkout}/tooling/land-queue/consumer-runs.ts`])
    const paths = listed.output.split('\n').filter(line => line !== '')
    if (!listed.ok || paths.length === 0) return Option.none<ReadonlyArray<string>>()
    runs = Option.some({ at, paths })

    return Option.some(paths)
  })

  let packages: Option.Option<{ readonly from: string; readonly to: string; readonly answer: string }> = Option.none()
  /**
   * `same` when the lockfiles of both commits give the consumer the same installed packages, else what differs or why
   * nobody can tell. Most changes of the lockfile are a package only other plugins use: five of them kept lane 1 idle for
   * 27 minutes in four hours (2026-12-24).
   */
  const packagesBetween = Effect.fnUntraced(function* (from: string, to: string) {
    if (Option.isSome(packages) && packages.value.from === from && packages.value.to === to) return packages.value.answer
    const compared = yield* capture('node', [`${input.checkout}/tooling/land-queue/consumer-packages.ts`, from, to])
    const answer = compared.ok ? lastLine(compared.output) : 'its packages could not be compared'
    packages = Option.some({ from, to, answer })

    return answer
  })

  /**
   * Whether main changed a file the consumer runs. Main moves with every land: draining for any of them idled one lane for
   * the whole of the other's gate after each land (2026-12-21, lane 1 after 2878). Any doubt counts as a change to drain for.
   */
  const runsChanged = Effect.fnUntraced(function* (from: string, to: string) {
    // A fetch writes refs through a lock file: killed mid-write it leaves `packed-refs.lock` behind, which blocks every
    // write in this repository (`ToCompletion` keeps it running when the caller that asked for it goes away).
    const fetched = yield* ToCompletion.run(git(['fetch', '-q', 'origin', 'main']))
    const changed = fetched.ok ? yield* git(['diff', '--name-only', from, to]) : fetched
    const listed = yield* runsAt(from)
    if (!changed.ok || Option.isNone(listed)) return Option.some<CheckoutMove>({ from, to, drain: true, changed: 'the changed files could not be read' })
    const touches = (path: string) => listed.value.some(run => (run.endsWith('/') ? path.startsWith(run) : path === run))

    const touched = changed.output.split('\n').filter(touches)
    const installed = touched.includes(lockfile) ? yield* packagesBetween(from, to) : 'same'
    // A lockfile that gives the queue the same packages is no reason to move: the next move for another file installs it.
    const files = touched.filter(file => file !== lockfile)
    const own = installed === 'same' ? files.find(drains) : `${lockfile}: ${installed}`

    return Option.map(Option.fromNullishOr(own ?? files[0]), (file): CheckoutMove => ({ from, to, drain: own !== undefined, changed: file }))
  })

  /** Where the checkout would move: main@origin, when it differs from the commit this process runs in a file it runs. */
  const behind = Effect.gen(function* () {
    if (running === '') running = yield* head
    const remote = yield* git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'])
    const to = remote.ok ? (lastLine(remote.output).split('\t')[0] ?? '') : ''
    if (running === '' || to === '' || running === to || unrelated === to) return Option.none<CheckoutMove>()
    const move = yield* runsChanged(running, to)
    if (Option.isNone(move)) unrelated = to

    return move
  })

  /**
   * Moves the checkout to `move.to` and reinstalls when the lockfile changed. Only a fast-forward of a clean checkout:
   * anything else is left as it is, with the reason. A failed install moves it back, so old code never runs on new deps.
   */
  const moveTo = Effect.fnUntraced(function* (move: Pick<CheckoutMove, 'from' | 'to'>) {
    const viaJj = yield* isJj
    // `behind` just fetched main with git. jj may not know that commit yet, and then it fetches by its own way.
    const known = viaJj ? yield* jj(['log', '--no-graph', '-r', move.to, '-T', 'commit_id']) : yield* git(['cat-file', '-e', `${move.to}^{commit}`])
    if (!known.ok) {
      const fetched = yield* ToCompletion.run(viaJj ? jj(['git', 'fetch', '--remote', 'origin', '--branch', 'main']) : git(['fetch', '-q', 'origin', 'main']))
      if (!fetched.ok) return Option.some(`fetch failed: ${lastLine(fetched.output)}`)
    }
    const here = yield* head
    if (!(yield* git(['merge-base', '--is-ancestor', here, move.to])).ok) return Option.some(`${here.slice(0, 12)} is not on main: left as it is`)
    const clean = viaJj
      ? lastLine((yield* jj(['log', '--no-graph', '-r', '@', '-T', 'empty'])).output) === 'true'
      : (yield* git(['status', '--porcelain', '--untracked-files=no'])).output === ''
    if (!clean) return Option.some('its working copy has changes: left as it is')
    const checkoutAt = (sha: string) => (viaJj ? jj(['rebase', '-r', '@', '-d', sha]) : git(['checkout', '-q', '--detach', sha]))
    const moved = yield* ToCompletion.run(checkoutAt(move.to))
    if (!moved.ok) return Option.some(`move failed: ${lastLine(moved.output)}`)
    const sameLockfile = (yield* git(['diff', '--quiet', move.from, move.to, '--', lockfile])).ok
    const installed = sameLockfile ? Option.none() : Option.some(yield* capture('pnpm', ['-C', input.checkout, 'install', '--frozen-lockfile']))
    if (Option.isNone(installed) || installed.value.ok) {
      // A consumer whose successor did not live keeps running: it hands over again when main moves again, not every minute.
      running = move.to
      return Option.none<string>()
    }
    // Moving back writes the working copy: `ToCompletion` keeps it going when the caller that asked for it goes away.
    yield* ToCompletion.run(checkoutAt(here))

    return Option.some(`pnpm install failed, moved back: ${lastLine(installed.value.output)}`)
  })

  return { behind, moveTo }
})

/**
 * Starts `$LANDQ_LAUNCHER run` (landq.sh exports it) detached. Through `capture` the spawner ended the launch's process
 * group as its scope closed, nohup'ed consumer included (nohup ignores only SIGHUP): a fresh consumer died unstarted.
 */
export const launchConsumer = (input: { readonly directory: string }) =>
  backgroundHook({ fleet: input.directory, command: 'bash "$LANDQ_LAUNCHER" run', logName: 'consumer.log' })
