import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  allowedRunsToday,
  circleCiMessageOf,
  creditsLeftOf,
  creditsUsedSince,
  creditsThisPeriod,
  daysLeftInPeriod,
  decide,
  DEFAULT_DEFINITION_ID,
  DEFAULT_PROJECT_SLUG,
  DEFAULT_WORKFLOW_NAME,
  defectFailure,
  emptyState,
  insightsRunsRequest,
  lastTriggeredOf,
  nextPageTokenOf,
  parseArgs,
  periodStartOf,
  pipelineRunRequest,
  policyDefaults,
  refusalOf,
  runsTodayOf,
  startPipeline,
  stateAfterTrigger,
  type CreditsReading,
  type DecideInput,
} from '../throttle.ts'

/**
 * `tooling/ci-circleci/throttle.ts` is the only thing that starts a CircleCI pipeline for `main` now, so every rule that
 * keeps the free month alive is held here with a fixed clock: the order is the policy, and a rule that stopped refusing
 * would spend 430 credits an hour. The two CLI cases run the real script against a real git repository with a real
 * `origin/main`, so the state file, the git reads and the no-token next step are proven, not mocked.
 */
const root = new URL('../../../', import.meta.url).pathname
const script = `${root}tooling/ci-circleci/throttle.ts`
const sha = 'b'.repeat(40)
const previous = 'a'.repeat(40)
const at = (iso: string) => new Date(iso)
const now = at('2026-12-01T12:00:00Z')

const read = (used: number): CreditsReading => ({ tag: 'read', used })
const unread = (why: string): CreditsReading => ({ tag: 'unread', why })

const input = (over: Partial<DecideInput> = {}): DecideInput => ({
  now,
  mainSha: sha,
  mainCommittedAt: at('2026-12-01T09:00:00Z'),
  lastTriggered: { sha: previous, at: at('2026-12-01T10:00:00Z') },
  credits: read(0),
  creditsLeft: 30_000,
  daysLeftInPeriod: 10,
  creditsPerRun: 250,
  runsToday: 0,
  policy: policyDefaults,
  ...over,
})

describe('the throttle policy', () => {
  it('refuses when main is the commit the last run already tested', () => {
    const decision = decide(input({ lastTriggered: { sha, at: at('2026-12-01T10:00:00Z') } }))
    assert.isFalse(decision.trigger)
    assert.include(decision.reason, 'nothing new')
  })

  it('holds the hour: a different tip under the min interval waits, a flag can shorten it', () => {
    const soon = decide(input({ lastTriggered: { sha: previous, at: at('2026-12-01T11:40:00Z') } }))
    assert.isFalse(soon.trigger)
    assert.include(soon.reason, 'too soon')
    assert.include(soon.reason, '20 min ago')
    const shortened = decide(input({ lastTriggered: { sha: previous, at: at('2026-12-01T11:40:00Z') }, policy: { ...policyDefaults, minIntervalMinutes: 10 } }))
    assert.isTrue(shortened.trigger)
  })

  it('debounces a tip younger than 15 min, and starts anyway once a change has waited 3 h', () => {
    const young = decide(input({ mainCommittedAt: at('2026-12-01T11:57:00Z'), lastTriggered: { sha: previous, at: at('2026-12-01T11:00:00Z') } }))
    assert.isFalse(young.trigger)
    assert.include(young.reason, 'debounce')
    const waited = decide(input({ mainCommittedAt: at('2026-12-01T11:57:00Z'), lastTriggered: { sha: previous, at: at('2026-12-01T08:30:00Z') } }))
    assert.isTrue(waited.trigger)
    assert.include(waited.reason, 'max wait')
  })

  it('starts the first run when no earlier trigger waits, instead of debouncing a tip that keeps moving', () => {
    const first = decide(input({ lastTriggered: null, mainCommittedAt: at('2026-12-01T11:58:00Z') }))
    assert.isTrue(first.trigger, 'with no recorded trigger there is nothing to wait out')
    assert.include(first.reason, 'first run')
    assert.include(first.reason, '2 min')
  })

  it('spends the day against the budget, never the month', () => {
    const spent = decide(input({ creditsLeft: 200, daysLeftInPeriod: 10, runsToday: 0 }))
    assert.isFalse(spent.trigger)
    assert.include(spent.reason, 'budget')
    assert.include(spent.reason, 'allows 0 run(s) today')
    const used = decide(input({ creditsLeft: 30_000, daysLeftInPeriod: 10, runsToday: 12 }))
    assert.isFalse(used.trigger)
    assert.include(used.reason, '12 already started')
    const left = decide(input({ creditsLeft: 30_000, daysLeftInPeriod: 10, runsToday: 11 }))
    assert.isTrue(left.trigger)
    assert.include(left.reason, "1 of today's 12 run(s) left")
  })

  it('counts the allowance as credits over days over one run', () => {
    assert.strictEqual(allowedRunsToday({ creditsLeft: 24_000, daysLeftInPeriod: 12, creditsPerRun: 250 }), 8)
    assert.strictEqual(allowedRunsToday({ creditsLeft: 0, daysLeftInPeriod: 12, creditsPerRun: 250 }), 0)
    assert.strictEqual(allowedRunsToday({ creditsLeft: 250, daysLeftInPeriod: 0, creditsPerRun: 250 }), 1)
    assert.strictEqual(allowedRunsToday({ creditsLeft: 17_109, daysLeftInPeriod: 28, creditsPerRun: 647 }), 1, 'a share under one run still allows one')
    assert.strictEqual(allowedRunsToday({ creditsLeft: 600, daysLeftInPeriod: 28, creditsPerRun: 647 }), 0, 'no run once one is unaffordable')
  })
})

/**
 * The budget rule is only as honest as the `creditsLeft` it divides: on 2026-12-02 06:53 the CLI printed
 * `30000 credits left over 29.8 day(s) at 647 a run allows 1 run(s) today` while the month had already spent 8,342
 * credits by 11-30 alone, because the default assumed the whole Free plan was still there. These cases feed the fixed
 * Insights page the API sends (no network: the request builder and the parser are pure) and hold both halves of the
 * reading: what the period spent, and the plan less that spend.
 */
describe('the credits this billing period spent', () => {
  /** One Insights page as `GET /insights/<slug>/workflows/<workflow>` sends it, cut down to the two keys that matter. */
  const page = (items: ReadonlyArray<{ readonly credits: number; readonly at: string }>, next: string | null = null) =>
    JSON.stringify({ items: items.map(item => ({ credits_used: item.credits, created_at: item.at })), next_page_token: next })

  it('sums the period’s runs from Insights, so what is left is the whole plan less what it spent', () => {
    const start = periodStartOf(now)
    assert.strictEqual(start.toISOString(), '2026-12-01T00:00:00.000Z', 'the period starts at the first day of the UTC month')
    const pages = [
      page(
        [
          { credits: 12_000, at: '2026-12-01T02:00:00Z' },
          { credits: 8_000, at: '2026-12-01T09:00:00Z' },
        ],
        'page-2',
      ),
      page([{ credits: 5_000, at: '2026-11-30T23:00:00Z' }]),
    ]
    assert.strictEqual(nextPageTokenOf(pages[0] ?? ''), 'page-2')
    assert.isNull(nextPageTokenOf(pages[1] ?? ''))
    assert.strictEqual(creditsUsedSince({ pages, periodStart: start }), 20_000, 'the 11-30 run belongs to the last period')
    assert.strictEqual(creditsLeftOf({ planCredits: 30_000, used: 20_000 }), 10_000)
    assert.strictEqual(creditsLeftOf({ planCredits: 30_000, used: 42_000 }), 0, 'a period over its plan is spent, never negative')
  })

  it('drops the day’s allowed runs to what the credits left can pay for', () => {
    assert.strictEqual(allowedRunsToday({ creditsLeft: 30_000, daysLeftInPeriod: 10, creditsPerRun: 647 }), 4, 'the month as a whole plan')
    assert.strictEqual(allowedRunsToday({ creditsLeft: 10_000, daysLeftInPeriod: 10, creditsPerRun: 647 }), 1, 'the month after 20,000 spent')
    const decision = decide(input({ credits: read(20_000), creditsLeft: 10_000, daysLeftInPeriod: 10, creditsPerRun: 647 }))
    assert.isTrue(decision.trigger)
    assert.include(decision.reason, 'credits: 20000 used, 10000 left this period')
    assert.include(decision.reason, "1 of today's 1 run(s) left")
    const spent = decide(input({ credits: read(20_000), creditsLeft: 10_000, daysLeftInPeriod: 10, creditsPerRun: 647, runsToday: 1 }))
    assert.isFalse(spent.trigger)
    assert.include(spent.reason, 'allows 1 run(s) today, and 1 already started')
  })

  it('prints the credits line on every decision, refusal included', () => {
    const nothingNew = decide(input({ credits: read(20_000), lastTriggered: { sha, at: at('2026-12-01T10:00:00Z') } }))
    assert.include(nothingNew.reason, 'credits: 20000 used, 30000 left this period')
    const tooSoon = decide(input({ credits: read(20_000), lastTriggered: { sha: previous, at: at('2026-12-01T11:40:00Z') } }))
    assert.include(tooSoon.reason, 'credits: 20000 used, 30000 left this period')
  })

  it('says the period is unread and assumes the whole plan when the API gives no answer', () => {
    const fallback = decide(input({ credits: unread('the Insights API answered HTTP 403') }))
    assert.include(fallback.reason, 'credits: unread (the Insights API answered HTTP 403), so 30000 left assumes the whole plan')
    assert.strictEqual(creditsUsedSince({ pages: ['{not json'], periodStart: periodStartOf(now) }), null, 'a page this tool cannot read is no reading at all')
    assert.strictEqual(creditsUsedSince({ pages: ['{"items":[{"created_at":"nope","credits_used":1}]}'], periodStart: periodStartOf(now) }), null)
  })

  it('asks Insights for the project’s runs on every branch, one page at a time', () => {
    const first = insightsRunsRequest({ projectSlug: DEFAULT_PROJECT_SLUG, workflowName: DEFAULT_WORKFLOW_NAME })
    assert.strictEqual(
      first.url,
      `https://circleci.com/api/v2/insights/${DEFAULT_PROJECT_SLUG}/workflows/ci?all-branches=true`,
      'credits are the account’s, so a pull-request run spends them too',
    )
    const second = insightsRunsRequest({ projectSlug: DEFAULT_PROJECT_SLUG, workflowName: DEFAULT_WORKFLOW_NAME, pageToken: 'abc/def' })
    assert.include(second.url, 'page-token=abc%2Fdef')
  })

  it.effect('reads the period across pages, and says why it is unread when Insights refuses', () =>
    Effect.gen(function* () {
      const answered =
        (page: string, status = 200) =>
        (request: HttpClientRequest.HttpClientRequest) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(page, { status, headers: { 'content-type': 'application/json' } })))
      const pages = HttpClient.make(request =>
        request.url.includes('page-token=page-2')
          ? answered(page([{ credits: 5_000, at: '2026-11-30T23:00:00Z' }]))(request)
          : answered(
              page(
                [
                  { credits: 12_000, at: '2026-12-01T02:00:00Z' },
                  { credits: 8_000, at: '2026-12-01T09:00:00Z' },
                ],
                'page-2',
              ),
            )(request),
      )
      const reading = yield* creditsThisPeriod({
        token: 'test-token',
        projectSlug: DEFAULT_PROJECT_SLUG,
        workflowName: DEFAULT_WORKFLOW_NAME,
        periodStart: periodStartOf(now),
      }).pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, pages)))
      assert.deepStrictEqual(reading, { tag: 'read', used: 20_000 }, 'both pages are read, and last period’s run is not counted')
      assert.notInclude(JSON.stringify(reading), 'test-token', 'the token is a header, never a value this tool prints')

      const refused = yield* creditsThisPeriod({
        token: 'test-token',
        projectSlug: DEFAULT_PROJECT_SLUG,
        workflowName: DEFAULT_WORKFLOW_NAME,
        periodStart: periodStartOf(now),
      }).pipe(Effect.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make(answered('{"message":"Project not found"}', 404)))))
      assert.deepStrictEqual(refused, { tag: 'unread', why: 'the Insights API answered HTTP 404, Project not found' })
    }),
  )
})

describe('the throttle state file', () => {
  it('keeps the last trigger and resets the day count at the UTC date', () => {
    const state = { lastTriggered: { sha: previous, at: '2026-12-01T10:00:00Z' }, day: '2026-12-01', runsToday: 2 }
    assert.strictEqual(runsTodayOf({ state, now }), 2)
    assert.strictEqual(runsTodayOf({ state, now: at('2026-12-02T00:01:00Z') }), 0)
    const next = stateAfterTrigger({ state, now, mainSha: sha })
    assert.deepStrictEqual(next, { lastTriggered: { sha, at: '2026-12-01T12:00:00.000Z' }, day: '2026-12-01', runsToday: 3 })
    assert.deepStrictEqual(lastTriggeredOf(next), { sha, at: now })
    assert.isNull(lastTriggeredOf(emptyState))
    assert.isNull(lastTriggeredOf({ ...emptyState, lastTriggered: { sha, at: 'not a date' } }))
  })

  it('ends the month at its next UTC reset', () => {
    assert.strictEqual(daysLeftInPeriod(at('2026-12-02T00:00:00Z')), 30)
  })
})

describe('the CircleCI pipeline trigger', () => {
  it('asks the GitHub App route with the project slug and the pipeline definition id', () => {
    const request = pipelineRunRequest({ projectSlug: DEFAULT_PROJECT_SLUG, definitionId: DEFAULT_DEFINITION_ID, branch: 'main' })
    assert.strictEqual(request.url, `https://circleci.com/api/v2/project/${DEFAULT_PROJECT_SLUG}/pipeline/run`)
    assert.notInclude(request.url, 'gh/astahmer/notrecode', 'a GitHub App project answers 404 on the gh/org/repo slug')
    assert.deepStrictEqual(request.body, {
      definition_id: DEFAULT_DEFINITION_ID,
      config: { branch: 'main' },
      checkout: { branch: 'main' },
    })
  })

  it('renders a refusal with the status, CircleCI’s own message and one next step', () => {
    const refusal = refusalOf({
      summary: `CircleCI refused to start a pipeline for main ${sha.slice(0, 12)}`,
      status: 404,
      body: '{"message":"Project not found"}',
      nextStep: 'Check the project slug (--project-slug) and that CIRCLECI_TOKEN can start a pipeline there, then run it again.',
    })
    assert.strictEqual(refusal.message, `CircleCI refused to start a pipeline for main ${sha.slice(0, 12)}: HTTP 404, Project not found`)
    assert.include(refusal.hint, '--project-slug')
    assert.strictEqual(circleCiMessageOf('{not json'), '{not json', 'a body that is not JSON is quoted, never dropped')
    assert.strictEqual(circleCiMessageOf(''), '')
  })

  it('renders a defect as one message with a next step, never silence', () => {
    const failure = defectFailure(new Error('Expected an HttpClientRequest'))
    assert.include(failure.message, 'unexpected error: Expected an HttpClientRequest')
    assert.include(failure.hint, 'report')
    assert.include(defectFailure('a thrown string').message, 'unexpected error: a thrown string')
  })

  it.effect('fails with the status and message instead of dying silently when CircleCI refuses', () =>
    Effect.gen(function* () {
      const client = HttpClient.make(request =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response('{"message":"Project not found"}', { status: 404, headers: { 'content-type': 'application/json' } }),
          ),
        ),
      )
      const failure = yield* startPipeline({ token: 'test-token', sha, projectSlug: DEFAULT_PROJECT_SLUG, definitionId: DEFAULT_DEFINITION_ID }).pipe(
        Effect.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Effect.flip,
      )
      assert.strictEqual(failure._tag, 'ThrottleFailed')
      assert.include(failure.message, 'HTTP 404')
      assert.include(failure.message, 'Project not found')
      assert.include(failure.hint, 'CIRCLECI_TOKEN')
    }),
  )
})

describe('the throttle flags', () => {
  const defaults = { repo: '/repo', stateFile: '/state' }

  it('takes every number and path from a flag, and refuses what it cannot read', () => {
    const parsed = parseArgs({
      ...defaults,
      args: [
        '--once',
        '--plan-credits',
        '12000',
        '--period-start',
        '2026-11-15T00:00:00Z',
        '--credits-per-run',
        '180',
        '--min-interval-minutes',
        '30',
        '--debounce-minutes',
        '5',
        '--max-wait-hours',
        '1',
        '--repo',
        '/other',
        '--state',
        '/other/state.json',
        '--project-slug',
        'circleci/aaa/bbb',
        '--definition-id',
        'definition-1',
      ],
    })
    assert.deepStrictEqual(parsed, {
      tag: 'options',
      options: {
        repo: '/other',
        stateFile: '/other/state.json',
        planCredits: 12_000,
        periodStart: at('2026-11-15T00:00:00Z'),
        creditsPerRun: 180,
        minIntervalMinutes: 30,
        debounceMinutes: 5,
        maxWaitHours: 1,
        projectSlug: 'circleci/aaa/bbb',
        definitionId: 'definition-1',
      },
    })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--help'] }), { tag: 'help' })
    const plain = parseArgs({ ...defaults, args: ['--once'] })
    assert.strictEqual(
      plain.tag === 'options' ? plain.options.creditsPerRun : undefined,
      647,
      'pipeline #645, whose every job ran its suite, cost 647 credits (Insights)',
    )
    assert.strictEqual(plain.tag === 'options' ? plain.options.planCredits : undefined, 30_000, "the Free plan's monthly allowance")
    assert.strictEqual(
      plain.tag === 'options' ? plain.options.periodStart : undefined,
      null,
      'no --period-start means the current UTC month, which only the clock can name',
    )
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--once', '--wat'] }), { tag: 'problem', problem: "unknown argument '--wat'" })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--once', '--plan-credits'] }), {
      tag: 'problem',
      problem: '--plan-credits needs a value (see --help)',
    })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--once', '--credits-per-run', 'lots'] }), {
      tag: 'problem',
      problem: "--credits-per-run takes a number of 0 or more, not 'lots'",
    })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: [] }), { tag: 'problem', problem: 'nothing to do without --once (see --help)' })
  })
})

const run = (input: { readonly args: ReadonlyArray<string>; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [script, ...input.args], { cwd: root, stdin: 'ignore', extendEnv: false, env: input.env }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 'unbounded' },
    )

    return { code: Number(code), stdout, stderr }
  })

const git = (input: { readonly cwd: string; readonly args: ReadonlyArray<string>; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('git', input.args, { cwd: input.cwd, stdin: 'ignore', extendEnv: false, env: input.env }))
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 'unbounded' },
    )

    if (Number(code) !== 0) throw new Error(`git ${input.args.join(' ')} failed: ${stderr}`)
    return stdout
  })

/** A real checkout whose `origin/main` is one commit made at a fixed, old date, and a home the state file can own. */
const checkout = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const home = path.join(dir, 'home')
    const origin = path.join(dir, 'origin.git')
    const work = path.join(dir, 'work')
    const env = {
      PATH: process.env['PATH'] ?? '',
      HOME: home,
      GIT_AUTHOR_NAME: 'notrecode CI',
      GIT_AUTHOR_EMAIL: 'ci@notrecode.invalid',
      GIT_COMMITTER_NAME: 'notrecode CI',
      GIT_COMMITTER_EMAIL: 'ci@notrecode.invalid',
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    }
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(work, { recursive: true })
    yield* git({ cwd: dir, args: ['init', '--bare', '--quiet', origin], env })
    yield* git({ cwd: work, args: ['init', '--quiet'], env })
    yield* git({ cwd: work, args: ['commit', '--allow-empty', '--quiet', '-m', 'test: a landing'], env })
    yield* git({ cwd: work, args: ['remote', 'add', 'origin', origin], env })
    yield* git({ cwd: work, args: ['push', '--quiet', 'origin', 'HEAD:main'], env })
    const main = (yield* git({ cwd: work, args: ['rev-parse', 'HEAD'], env })).trim()

    return { dir, home, work, main, env, stateFile: path.join(dir, 'state.json') }
  })

const stateOn = (input: { readonly file: string; readonly state: object }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(input.file, JSON.stringify(input.state))
  })

// Side by side: each case waits on its own children, in its own folder.
describe.concurrent('the throttle command', () => {
  it.effect(
    'says nothing new and starts nothing when main is the tested commit',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const repo = yield* checkout()
          yield* stateOn({ file: repo.stateFile, state: { lastTriggered: { sha: repo.main, at: '2026-12-01T10:00:00Z' }, day: '2026-12-01', runsToday: 1 } })
          const result = yield* run({
            args: ['--once', '--repo', repo.work, '--state', repo.stateFile, '--credits-per-run', '250'],
            env: { PATH: repo.env['PATH'] ?? '', HOME: repo.home },
          })
          assert.strictEqual(result.code, 0, result.stderr)
          assert.include(result.stdout, `nothing new: main is ${repo.main.slice(0, 12)}`)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.effect(
    'exits 1 and prints the failure with its next step instead of swallowing it',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const repo = yield* checkout()
          yield* fs.writeFileString(repo.stateFile, 'not json')
          const result = yield* run({
            args: ['--once', '--repo', repo.work, '--state', repo.stateFile, '--credits-per-run', '250'],
            env: { PATH: repo.env['PATH'] ?? '', HOME: repo.home },
          })
          assert.strictEqual(result.code, 1, result.stdout)
          assert.include(result.stderr, 'is not what this tool writes')
          assert.include(result.stderr, 'Delete') // the hint is printed, not just the typed error
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )

  it.effect(
    'names the one next step instead of failing when no token is stored, and writes no state',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const repo = yield* checkout()
          const result = yield* run({
            args: ['--once', '--repo', repo.work, '--state', repo.stateFile, '--credits-per-run', '250'],
            env: { PATH: repo.env['PATH'] ?? '', HOME: repo.home },
          })
          assert.strictEqual(result.code, 0, result.stderr)
          assert.include(result.stdout, 'would run:')
          assert.include(result.stdout, 'https://app.circleci.com/settings/user/tokens')
          assert.include(result.stdout, 'CIRCLECI_TOKEN')
          assert.isFalse(yield* fs.exists(repo.stateFile), 'a run that never started must not spend the day budget')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
