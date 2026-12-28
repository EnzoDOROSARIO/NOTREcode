import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { makeKernel } from '@notrecode/kernel/kernel'
import { withInvocation } from '@notrecode/kernel/invocation'
import { human } from '@notrecode/kernel-test/invocation'
import { IdleTime } from '@notrecode/kernel-test/idle-time'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Duration, Effect, Fiber, FileSystem, Layer, Option, Path, PlatformError, Sink, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { landingEnqueue } from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { checkGitPullRequests } from '../src/pull-request-check.ts'
import { program } from '../src/landing-ledger-main.ts'
import { type Answering, answeredPrograms, memoryHistory, realHistory } from './answered-programs.ts'
import { callProgram } from './call-program.ts'

const alice = human('alice', { correlationId: 'test' })
const ada = 'ada@example.com'
const grace = 'grace@example.com'
const oldHead = '0123456789ab0000000000000000000000000000'
const newHead = 'ba98000000000000000000000000000000000000'

const ghJson = (input: { readonly isDraft?: boolean; readonly state?: string; readonly head?: string }) =>
  JSON.stringify({
    number: 12,
    title: 'feat: widget',
    url: 'https://github.com/acme/widget/pull/12',
    state: input.state ?? 'OPEN',
    isDraft: input.isDraft ?? false,
    author: { login: 'mona' },
    isCrossRepository: false,
    headRefName: 'feature',
    baseRefName: 'main',
    headRefOid: input.head ?? oldHead,
    baseRefOid: '0'.repeat(40),
    headRepository: { name: 'widget' },
    headRepositoryOwner: { login: 'acme' },
  })

const ready = (overrides: { readonly isDraft?: boolean; readonly state?: string; readonly head?: string } = {}) => ({
  stdout: `${ghJson(overrides)}\n`,
})

const ghNoAnswer: Answering = () => Effect.succeed({ code: 1, stderr: 'HTTP 500 from api.github.com\n' })
const ghBadJson: Answering = () => Effect.succeed({ stdout: '{not json\n' })

interface RevisionSpec {
  readonly message: string
  readonly author?: { readonly name: string; readonly email: string }
  readonly email?: string
  readonly jjEmail?: string
  readonly gh?: Answering
  readonly secondMessage?: string
}

const enqueueFixture = Effect.fnUntraced(function* (spec: RevisionSpec) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-enqueue-' })
  const history = yield* memoryHistory({ root, origin: true, email: spec.email ?? ada, ...(spec.jjEmail === undefined ? {} : { jjEmail: spec.jjEmail }) })
  const main = yield* history.commit({ files: { 'a.txt': 'a\n' }, message: 'base' })
  yield* history.push('main', main)
  const first = yield* history.commit({
    parent: main,
    files: { 'b.txt': 'b\n' },
    message: spec.message,
    ...(spec.author === undefined ? {} : { author: spec.author }),
  })
  const tip =
    spec.secondMessage === undefined
      ? first
      : yield* history.commit({
          parent: first,
          files: { 'c.txt': 'c\n' },
          message: spec.secondMessage,
          ...(spec.author === undefined ? {} : { author: spec.author }),
        })
  yield* history.push('l-line', tip)
  const queue = path.join(root, 'land-queue.txt')
  const ledger = path.join(root, 'ledger.tsv')
  yield* fs.writeFileString(queue, '')
  yield* fs.writeFileString(ledger, '')
  const conf = path.join(root, 'landq.conf')
  yield* fs.writeFileString(
    conf,
    [`fleet=${root}/landq`, `state=${root}/landq/state`, `repo=${history.repo}`, 'host host-a,config=/h/lander.conf,cmd=true', ''].join('\n'),
  )
  const calls: Array<string> = []
  const ghHandler: Answering = spec.gh ?? (() => Effect.succeed({ code: 1, stderr: 'gh must not be called\n' }))
  const counting: Answering = asked =>
    Effect.suspend(() => {
      calls.push(asked.args.join(' '))
      return ghHandler(asked)
    })
  const spawner = yield* answeredPrograms({ ...history.programs, gh: counting })

  return { fs, path, root, history, main, first, tip, queue, ledger, conf, calls, spawner }
})

const invokeRevision = (
  fixture: {
    readonly queue: string
    readonly ledger: string
    readonly history: { readonly repo: string }
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  },
  id: string,
  ownAuthors?: ReadonlyArray<string>,
  remoteName?: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-enqueue-db-' })
    const database = yield* Layer.build(SqlitePlatform.node({ filename: path.join(directory, 'integrations.db') }))
    const kernel = yield* makeKernel([
      runsPlugin(),
      integrationQueuePlugin({
        paused: true,
        ...(ownAuthors === undefined ? {} : { ownAuthors }),
        ...(remoteName === undefined ? {} : { remote: { name: remoteName } }),
        fleet: {
          queue: fixture.queue,
          ledger: fixture.ledger,
          repo: fixture.history.repo,
        },
      }),
    ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fixture.spawner), Effect.provideContext(database))
    return yield* kernel.invoke(landingEnqueue, { id: id.slice(0, 12), bookmark: 'l-line' }).pipe(withInvocation(alice))
  })

const enqueueShell = (fixture: { readonly conf: string; readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service'] }) =>
  callProgram(program.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fixture.spawner)), {
    args: ['--conf', fixture.conf, 'enqueue', 'l-line', '--by', 'test'],
    env: { LANDQ_NO_START: '1' },
  })

const isPullRequestRefusal = (value: unknown): value is { readonly _tag: 'LandingPullRequestRefused'; readonly message: string; readonly hint: string } => {
  if (typeof value !== 'object' || value === null) return false
  if (!('_tag' in value) || value._tag !== 'LandingPullRequestRefused') return false
  if (!('message' in value) || typeof value.message !== 'string') return false
  if (!('hint' in value) || typeof value.hint !== 'string') return false

  return true
}

const refusalOf = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<{ readonly message: string; readonly hint: string }, never, R> =>
  Effect.matchEffect(effect, {
    onSuccess: value => Effect.die(new Error(`expected LandingPullRequestRefused, got ${String(value)}`)),
    onFailure: exit =>
      isPullRequestRefusal(exit)
        ? Effect.succeed({ message: exit.message, hint: exit.hint })
        : Effect.die(new Error(`expected LandingPullRequestRefused, got ${String(exit)}`)),
  })

const hangingGhSpawner = (base: ChildProcessSpawner.ChildProcessSpawner['Service']) =>
  ChildProcessSpawner.make(command =>
    command._tag === 'StandardCommand' && command.command === 'gh'
      ? Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.never,
            exitStatus: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        )
      : base.spawn(command),
  )

const missingGhSpawner = (base: ChildProcessSpawner.ChildProcessSpawner['Service']) =>
  ChildProcessSpawner.make(command =>
    command._tag === 'StandardCommand' && command.command === 'gh'
      ? Effect.fail(
          PlatformError.systemError({
            _tag: 'NotFound',
            module: 'ChildProcess',
            method: 'spawn',
            pathOrDescriptor: 'gh',
            description: 'gh was not found',
          }),
        )
      : base.spawn(command),
  )

describe('landing.enqueue refuses a pull request at the operation', () => {
  const refusals = [
    {
      name: 'draft',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ isDraft: true })) } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }) => {
        assert.strictEqual(got.message, 'Pull request #12 is still a draft, so nothing of it lands.')
        assert.strictEqual(got.hint, 'Wait until its author marks it ready for review, then enqueue again.')
      },
    },
    {
      name: 'closed without merge',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ state: 'CLOSED' })) } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }) => {
        assert.strictEqual(got.message, 'Pull request #12 was closed without being merged, so nothing of it lands.')
        assert.strictEqual(got.hint, 'Ask its author to reopen it, then enqueue again.')
      },
    },
    {
      name: 'another head',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ head: newHead })) } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }) => {
        assert.strictEqual(got.message, 'Pull request #12 has new commits: this line was made from 0123456789ab and its head is now ba9800000000….')
        assert.strictEqual(got.hint, 'Take the new commits, write `Pull-Request: #12 at <head>` in the revision, then enqueue again.')
      },
    },
    {
      name: 'named without mark',
      spec: { message: 'feat: copy of PR #12' } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }, short: string) => {
        assert.strictEqual(got.message, `The text of ${short} names pull request #12 but not the commit it was made from.`)
        assert.strictEqual(
          got.hint,
          'Add the line `Pull-Request: #12 at <head commit>`, or `Pull-Request: #12 not taken: <why>` when the line holds nothing of it.',
        )
      },
    },
    {
      name: 'unreadable mark',
      spec: { message: 'feat: copy\n\nPull-Request: #12 at nope' } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }, short: string) => {
        assert.strictEqual(got.message, `The line \`Pull-Request: #12 at nope\` in ${short} cannot be read.`)
        assert.strictEqual(
          got.hint,
          'Write `Pull-Request: #<number> at <40 hex>`, or `Pull-Request: #<number> not taken: <why>` when the line holds nothing of it.',
        )
      },
    },
    {
      name: 'conflicting heads',
      spec: { message: `feat: one\n\nPull-Request: #12 at ${oldHead}`, secondMessage: `feat: two\n\nPull-Request: #12 at ${newHead}` } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }) => {
        assert.strictEqual(got.message, 'The text of the line gives pull request #12 two different heads: 0123456789ab and ba9800000000.')
        assert.strictEqual(got.hint, 'Keep one head: write `Pull-Request: #12 at <head>` in the revision, then enqueue again.')
      },
    },
    {
      name: 'another author without a mark',
      spec: { message: 'feat: grace wrote this', author: { name: 'Grace', email: grace }, email: ada } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }, short: string) => {
        assert.strictEqual(got.message, `Commit ${short} was written by Grace, and its text does not say which pull request it comes from.`)
        assert.strictEqual(
          got.hint,
          'Add the line `Pull-Request: #<number> at <head commit>` to its text, then enqueue again. If Grace lands here too, add their address to integration-queue.ownAuthors.',
        )
      },
    },
    {
      name: 'no own address',
      spec: { message: 'feat: no address here', email: '' } satisfies RevisionSpec,
      check: (got: { message: string; hint: string }) => {
        assert.strictEqual(got.message, `This host has no address to tell the queue's own commits from others, so nothing lands.`)
        assert.strictEqual(got.hint, 'Run `git config --global user.email <address>` here, or fill integration-queue.ownAuthors, then enqueue again.')
      },
    },
  ]

  for (const refusal of refusals)
    it.live(`refuses ${refusal.name} and writes nothing`, () =>
      Effect.gen(function* () {
        const fixture = yield* enqueueFixture(refusal.spec)
        const before = yield* fixture.fs.readFileString(fixture.ledger)
        const got = yield* refusalOf(invokeRevision(fixture, fixture.tip))
        refusal.check(got, fixture.tip.slice(0, 12))
        assert.strictEqual(yield* fixture.fs.readFileString(fixture.ledger), before, 'nothing was written to the ledger')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )

  it.live('refuses the no-answer cases: gh missing, non-zero exit and unreadable JSON', () =>
    Effect.gen(function* () {
      for (const variant of ['missing', 'exit', 'json'] as const) {
        const fixture = yield* enqueueFixture({
          message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`,
          gh: variant === 'exit' ? ghNoAnswer : variant === 'json' ? ghBadJson : () => Effect.succeed({ stdout: '' }),
        })
        const spawner = variant === 'missing' ? missingGhSpawner(fixture.spawner) : fixture.spawner
        const got = yield* refusalOf(invokeRevision({ ...fixture, spawner }, fixture.tip))
        assert.include(got.message, 'GitHub did not say whether pull request #12 is ready, so nothing of it lands: ')
        assert.include(got.hint, 'Run `gh pr view 12 --repo acme/widget` on this host until it answers, then enqueue again.')
        if (variant === 'exit') assert.include(got.message, 'exited 1')
        if (variant === 'json') assert.include(got.message, 'no readable pull request JSON')
        if (variant === 'missing') assert.include(got.message, 'gh could not start')
      }
    }).pipe(Effect.scoped, Effect.provide(IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  )

  it.effect('refuses a gh read that never finishes after three 20 s tries and two 5 s waits, on TestClock', () =>
    Effect.gen(function* () {
      const fixture = yield* enqueueFixture({ message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, email: ada })
      const base = yield* answeredPrograms({ ...fixture.history.programs })
      const spawner = hangingGhSpawner(base)
      const fiber = yield* Effect.forkChild(
        checkGitPullRequests({
          spawner,
          gitDir: `${fixture.history.repo}/.git`,
          base: 'main',
          target: fixture.tip,
          ownAuthors: [],
          fetchBase: false,
          skipIfAncestor: false,
        }),
      )
      for (let step = 0; step < 100 && fiber.pollUnsafe() === undefined; step++) {
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.seconds(5))
      }
      const refused = yield* Fiber.join(fiber)
      if (Option.isNone(refused)) return assert.fail('a timeout must be a refusal')
      assert.include(refused.value.message, 'GitHub did not say whether pull request #12 is ready, so nothing of it lands: ')
      assert.include(refused.value.message, 'did not finish in time')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('passes not taken and an own author in another letter case, and calls no gh', () =>
    Effect.gen(function* () {
      const notTaken = yield* enqueueFixture({ message: 'docs: talks about it\n\nPull-Request: #12 not taken: just words', email: ada })
      const queued = yield* invokeRevision(notTaken, notTaken.tip)
      assert.strictEqual(queued.entry?.bookmark, 'l-line')
      assert.strictEqual(notTaken.calls.length, 0)

      const own = yield* enqueueFixture({
        message: 'feat: own commit',
        author: { name: 'Ada', email: 'ADA@EXAMPLE.COM' },
        email: ada,
      })
      const landed = yield* invokeRevision(own, own.tip)
      assert.strictEqual(landed.entry?.bookmark, 'l-line')
      assert.strictEqual(own.calls.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('passes a commit by an address listed in ownAuthors', () =>
    Effect.gen(function* () {
      const fixture = yield* enqueueFixture({
        message: 'feat: grace wrote this',
        author: { name: 'Grace', email: grace },
        email: ada,
      })
      const queued = yield* invokeRevision(fixture, fixture.tip, [grace])
      assert.strictEqual(queued.entry?.bookmark, 'l-line')
      assert.strictEqual(fixture.calls.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('passes a commit by the jj user.email when git has no address', () =>
    Effect.gen(function* () {
      const fixture = yield* enqueueFixture({
        message: 'feat: own by jj',
        author: { name: 'Ada', email: ada },
        email: '',
        jjEmail: ada,
      })
      const queued = yield* invokeRevision(fixture, fixture.tip)
      assert.strictEqual(queued.entry?.bookmark, 'l-line')
      assert.strictEqual(fixture.calls.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('fetches the base once before refusing a branch on a newer base whose landed commit has another author', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-newer-base-' })
        const history = yield* realHistory({ root, origin: true, email: ada })
        const remote = yield* captureProcess({
          command: 'git',
          args: ['--git-dir', path.join(history.repo, '.git'), 'remote', 'set-url', 'origin', path.join(root, 'origin.git')],
          timeout: '30 seconds',
          maxBytes: 64 * 1024,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        assert.strictEqual(remote.exitCode, 0)
        const base = yield* history.commit({ files: { 'a.txt': 'a\n' }, message: 'base' })
        yield* history.push('main', base)
        const foreign = yield* history.commit({
          parent: base,
          files: { 'f.txt': 'f\n' },
          message: 'feat: grace landed',
          author: { name: 'Grace', email: grace },
        })
        yield* history.push('main', foreign)
        const stale = yield* captureProcess({
          command: 'git',
          args: ['--git-dir', path.join(history.repo, '.git'), 'update-ref', 'refs/remotes/origin/main', base],
          timeout: '30 seconds',
          maxBytes: 64 * 1024,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        assert.strictEqual(stale.exitCode, 0)
        const tip = yield* history.commit({ parent: foreign, files: { 'b.txt': 'b\n' }, message: 'feat: ada line' })
        yield* history.push('l-line', tip)
        const queue = path.join(root, 'land-queue.txt')
        const ledger = path.join(root, 'ledger.tsv')
        yield* fs.writeFileString(queue, '')
        yield* fs.writeFileString(ledger, '')
        const queued = yield* invokeRevision({ queue, ledger, history, spawner }, tip)
        assert.strictEqual(queued.entry?.bookmark, 'l-line')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('reads the base from the queue remote name instead of origin', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-remote-name-' })
        const history = yield* realHistory({ root, origin: true, email: ada })
        const base = yield* history.commit({ files: { 'a.txt': 'a\n' }, message: 'base' })
        yield* history.push('main', base)
        const tip = yield* history.commit({ parent: base, files: { 'b.txt': 'b\n' }, message: 'feat: ada line' })
        yield* history.push('l-line', tip)
        const gitDir = path.join(history.repo, '.git')
        for (const args of [
          ['--git-dir', gitDir, 'remote', 'rename', 'origin', 'upstream'],
          ['--git-dir', gitDir, 'remote', 'set-url', 'upstream', path.join(root, 'origin.git')],
        ]) {
          const ran = yield* captureProcess({ command: 'git', args, timeout: '30 seconds', maxBytes: 64 * 1024 }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          )
          assert.strictEqual(ran.exitCode, 0)
        }
        const queue = path.join(root, 'land-queue.txt')
        const ledger = path.join(root, 'ledger.tsv')
        yield* fs.writeFileString(queue, '')
        yield* fs.writeFileString(ledger, '')
        const refused = yield* checkGitPullRequests({
          spawner,
          gitDir,
          repo: history.repo,
          remote: 'upstream',
          base: 'main',
          target: tip,
          ownAuthors: [ada],
          fetchBase: true,
          skipIfAncestor: true,
        })
        assert.isTrue(Option.isNone(refused))
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('landq.sh enqueue refuses a pull request at the shell entry', () => {
  for (const refusal of [
    {
      name: 'draft',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ isDraft: true })) } satisfies RevisionSpec,
      text: 'Pull request #12 is still a draft, so nothing of it lands.',
      ghCalls: 1,
    },
    {
      name: 'closed',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ state: 'CLOSED' })) } satisfies RevisionSpec,
      text: 'Pull request #12 was closed without being merged, so nothing of it lands.',
      ghCalls: 1,
    },
    {
      name: 'another head',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ head: newHead })) } satisfies RevisionSpec,
      text: 'Pull request #12 has new commits: this line was made from 0123456789ab and its head is now ba9800000000….',
      ghCalls: 1,
    },
    {
      name: 'named without mark',
      spec: { message: 'feat: copy of PR #12' } satisfies RevisionSpec,
      text: 'names pull request #12 but not the commit it was made from.',
      ghCalls: 0,
    },
    { name: 'unreadable mark', spec: { message: 'feat: copy\n\nPull-Request: #12 at nope' } satisfies RevisionSpec, text: 'cannot be read.', ghCalls: 0 },
    {
      name: 'another author',
      spec: { message: 'feat: grace wrote this', author: { name: 'Grace', email: grace }, email: ada } satisfies RevisionSpec,
      text: 'was written by Grace, and its text does not say which pull request it comes from.',
      ghCalls: 0,
    },
    {
      name: 'no own address',
      spec: { message: 'feat: no address here', email: '' } satisfies RevisionSpec,
      text: `This host has no address to tell the queue's own commits from others, so nothing lands.`,
      ghCalls: 0,
    },
  ])
    it.live(`refuses ${refusal.name} and writes no ledger row`, () =>
      Effect.gen(function* () {
        const fixture = yield* enqueueFixture(refusal.spec)
        const ran = yield* enqueueShell(fixture)
        assert.strictEqual(ran.code, 1)
        assert.include(`${ran.stdout}${ran.stderr}`, refusal.text)
        assert.notInclude(ran.stdout, 'QUEUED')
        assert.strictEqual(yield* fixture.fs.readFileString(fixture.ledger), '', 'nothing was written to the ledger')
        assert.strictEqual(fixture.calls.length, refusal.ghCalls, 'a gh refusal asks gh once; a text refusal asks none')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )

  it.live(
    'refuses a no-answer check and a conflicting head before any ledger write',
    () =>
      Effect.gen(function* () {
        const noAnswer = yield* enqueueFixture({ message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: ghNoAnswer })
        const ran = yield* enqueueShell(noAnswer)
        assert.strictEqual(ran.code, 1)
        assert.include(ran.stdout, 'GitHub did not say whether pull request #12 is ready, so nothing of it lands: ')
        assert.include(ran.stdout, 'Run `gh pr view 12 --repo acme/widget` on this host until it answers, then enqueue again.')
        assert.strictEqual(yield* noAnswer.fs.readFileString(noAnswer.ledger), '')

        const conflict = yield* enqueueFixture({
          message: `feat: one\n\nPull-Request: #12 at ${oldHead}`,
          secondMessage: `feat: two\n\nPull-Request: #12 at ${newHead}`,
        })
        const conflictRan = yield* enqueueShell(conflict)
        assert.strictEqual(conflictRan.code, 1)
        assert.include(conflictRan.stdout, 'two different heads')
        assert.strictEqual(yield* conflict.fs.readFileString(conflict.ledger), '')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    25_000,
  )

  it.live('passes a commit by an address in own_authors from landq.conf', () =>
    Effect.gen(function* () {
      const fixture = yield* enqueueFixture({
        message: 'feat: grace wrote this',
        author: { name: 'Grace', email: grace },
        email: ada,
      })
      yield* fixture.fs.writeFileString(fixture.conf, `own_authors=${grace}\n`, { flag: 'a' })
      const ran = yield* enqueueShell(fixture)
      assert.strictEqual(ran.code, 0, `${ran.stdout}${ran.stderr}`)
      assert.include(ran.stdout, 'QUEUED 1 l-line')
      assert.strictEqual(fixture.calls.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('queues a not taken line and an own author line with no gh call', () =>
    Effect.gen(function* () {
      const notTaken = yield* enqueueFixture({ message: 'docs: pulls mention of it\n\nPull-Request: #12 not taken: just words', email: ada })
      const first = yield* enqueueShell(notTaken)
      assert.strictEqual(first.code, 0, `${first.stdout}${first.stderr}`)
      assert.include(first.stdout, 'QUEUED 1 l-line')
      assert.strictEqual(notTaken.calls.length, 0)

      const own = yield* enqueueFixture({ message: 'feat: own', author: { name: 'Ada', email: 'ADA@EXAMPLE.COM' }, email: ada })
      const second = yield* enqueueShell(own)
      assert.strictEqual(second.code, 0, `${second.stdout}${second.stderr}`)
      assert.strictEqual(own.calls.length, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
