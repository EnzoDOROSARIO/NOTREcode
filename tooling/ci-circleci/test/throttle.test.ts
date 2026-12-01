import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  allowedRunsToday,
  creditsPerRunFrom,
  daysLeftInPeriod,
  decide,
  emptyState,
  lastTriggeredOf,
  MEASURED_SINCE,
  parseArgs,
  policyDefaults,
  runsTodayOf,
  stateAfterTrigger,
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

const input = (over: Partial<DecideInput> = {}): DecideInput => ({
  now,
  mainSha: sha,
  mainCommittedAt: at('2026-12-01T09:00:00Z'),
  lastTriggered: { sha: previous, at: at('2026-12-01T10:00:00Z') },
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
    const spent = decide(input({ creditsLeft: 1_000, daysLeftInPeriod: 10, runsToday: 0 }))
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
  })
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

describe('the credits a run costs', () => {
  it('divides the measured 8,342 credits by the pipelines since Nov 29', () => {
    const since = new Date(MEASURED_SINCE)
    const runs = Array.from({ length: 40 }, () => ({ created_at: '2026-11-30T10:00:00Z' }))
    assert.strictEqual(creditsPerRunFrom({ runs: [...runs, { created_at: '2026-11-20T10:00:00Z' }], since }), 209)
    assert.isUndefined(creditsPerRunFrom({ runs: runs.slice(0, 1), since }), 'one run cannot average 8,342 credits')
    assert.isUndefined(creditsPerRunFrom({ runs: [], since }))
  })
})

describe('the throttle flags', () => {
  const defaults = { repo: '/repo', stateFile: '/state' }

  it('takes every number and path from a flag, and refuses what it cannot read', () => {
    const parsed = parseArgs({
      ...defaults,
      args: [
        '--once',
        '--credits-left',
        '12000',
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
      ],
    })
    assert.deepStrictEqual(parsed, {
      tag: 'options',
      options: {
        repo: '/other',
        stateFile: '/other/state.json',
        creditsLeft: 12_000,
        creditsPerRun: 180,
        minIntervalMinutes: 30,
        debounceMinutes: 5,
        maxWaitHours: 1,
      },
    })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--help'] }), { tag: 'help' })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--once', '--wat'] }), { tag: 'problem', problem: "unknown argument '--wat'" })
    assert.deepStrictEqual(parseArgs({ ...defaults, args: ['--once', '--credits-left'] }), {
      tag: 'problem',
      problem: '--credits-left needs a value (see --help)',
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
      GIT_AUTHOR_NAME: 'maocode CI',
      GIT_AUTHOR_EMAIL: 'ci@maocode.invalid',
      GIT_COMMITTER_NAME: 'maocode CI',
      GIT_COMMITTER_EMAIL: 'ci@maocode.invalid',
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

describe('the throttle command', () => {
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
