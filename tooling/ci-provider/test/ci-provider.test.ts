import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { jqAbsent } from './jq.ts'

/**
 * `.github/ci-provider` picks the CI lane: `auto`, `sengi`, `github` or `circleci`. Both providers run
 * `.github/workflows/ci.yml`, and `.github/scripts/ci-provider.sh` in its `changes` job says whether this provider runs the
 * push and on which runner. These run the real script with each provider's environment against a `file://` stand-in for
 * the GitHub API (curl drops the query string of a `file://` URL, so each endpoint is one file), then hold the workflow
 * to gating and placing every later job on the answer, so one push never pays two providers or waits on a spent label.
 */
const root = new URL('../../../', import.meta.url).pathname
const githubRunId = '46266026291'
const circleRunId = '5034460f-c7c4-4c43-9457-de07e2029e7b'
const builtSha = 'a'.repeat(40)
const sengiLabel = 'sengi-basic-2-ubuntu-2404'
const now = Date.parse('2026-11-29T17:00:00Z') / 1000

type Job = {
  readonly labels: ReadonlyArray<string>
  readonly runner: string
  readonly created: string
  readonly status: string
  readonly conclusion: string | null
  readonly completed?: string
}

const job = (input: Job) => ({
  labels: input.labels,
  runner_name: input.runner,
  created_at: input.created,
  started_at: input.created,
  completed_at: input.completed ?? null,
  status: input.status,
  conclusion: input.conclusion,
})
const stuckOnSengi = job({ labels: [sengiLabel], runner: '', created: '2026-11-29T16:50:00Z', status: 'queued', conclusion: null })
const refusedOnGithub = job({
  labels: ['ubuntu-latest'],
  runner: '',
  created: '2026-11-29T16:55:00Z',
  status: 'completed',
  conclusion: 'failure',
  completed: '2026-11-29T16:55:02Z',
})
const ranOnSengi = job({
  labels: [sengiLabel],
  runner: 'sengi-1',
  created: '2026-11-29T16:40:00Z',
  status: 'completed',
  conclusion: 'success',
  completed: '2026-11-29T16:41:00Z',
})

/** Runs 7 and 8, with these jobs, are the stand-in API's recent and waiting `ci` runs; run 7 can be cancelled. */
const history = (input: { readonly run7: ReadonlyArray<object>; readonly run8?: ReadonlyArray<object> }) => ({
  'repos/o/r/actions/workflows/ci.yml/runs': JSON.stringify({ workflow_runs: [{ id: 7 }, { id: 8 }] }),
  'repos/o/r/actions/runs/7/jobs': JSON.stringify({ jobs: input.run7 }),
  'repos/o/r/actions/runs/8/jobs': JSON.stringify({ jobs: input.run8 ?? [] }),
  'repos/o/r/actions/runs/7/cancel': '',
})

/** A real repository holding one commit with `message`, so the script's `git log -1 --format=%B` reads a real tip. */
const commitWith = (input: { readonly dir: string; readonly message: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const run = (args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make('git', args, {
            cwd: input.dir,
            stdin: 'ignore',
            extendEnv: false,
            env: { PATH: process.env.PATH ?? '', HOME: input.dir, GIT_TERMINAL_PROMPT: '0' },
          }),
        )
        const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })

        assert.strictEqual(Number(code), 0, `git ${args.join(' ')} must succeed`)
        return stdout
      })
    yield* run(['init', '--quiet'])
    yield* run([
      '-c',
      'user.name=notrecode CI',
      '-c',
      'user.email=ci@notrecode.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      input.message,
    ])

    return (yield* run(['rev-parse', 'HEAD'])).trim()
  })

const select = (input: {
  readonly switchValue: string
  readonly runId: string
  readonly event: string
  /** A commit message in a real repository at the tip, for the rules that read it. */
  readonly commit?: string
  readonly env?: Record<string, string>
  readonly api?: Record<string, string>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const switchFile = path.join(dir, 'ci-provider')
      const output = path.join(dir, 'output')
      const api = path.join(dir, 'api')
      yield* fs.writeFileString(switchFile, `${input.switchValue}\n`)
      yield* fs.writeFileString(output, '')
      const tip = input.commit === undefined ? builtSha : yield* commitWith({ dir, message: input.commit })
      const env = {
        PATH: process.env.PATH,
        CI_PROVIDER_FILE: switchFile,
        CI_LANE_NOW: String(now),
        GITHUB_OUTPUT: output,
        GITHUB_RUN_ID: input.runId,
        GITHUB_EVENT_NAME: input.event,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_API_URL: `file://${api}`,
        GH_TOKEN: 'job-token',
        GITHUB_SHA: tip,
        ...input.env,
      }
      for (const [file, text] of Object.entries(input.api ?? {})) {
        yield* fs.makeDirectory(path.dirname(path.join(api, file)), { recursive: true })
        yield* fs.writeFileString(path.join(api, file), text)
      }
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('bash', [path.join(root, '.github/scripts/ci-provider.sh')], {
          cwd: dir,
          stdin: 'ignore',
          // A clean environment: a run on CircleCI itself must not leak its own `CIRCLECI` into the GitHub cases.
          extendEnv: false,
          env,
        }),
      )
      const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })
      const outputs = Object.fromEntries(
        (yield* fs.readFileString(output))
          .split('\n')
          .filter(line => line.includes('='))
          .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      )

      return { code: Number(code), stdout, outputs }
    }),
  ).pipe(Effect.provide(NodeServices.layer))

const onMain = { GITHUB_REF: 'refs/heads/main' }
const onGithub = { provider: 'github' }
const onCircle = { provider: 'circleci' }

// Side by side: each case waits on its own children, in its own folder.
describe.skipIf(jqAbsent)('ci lane switch', { concurrent: true }, () => {
  it.effect('a forced lane runs on its own provider only, and an explicit dispatch runs where it was asked', () =>
    Effect.gen(function* () {
      const github = yield* select({ switchValue: 'github', runId: githubRunId, event: 'push' })
      assert.strictEqual(github.code, 0)
      assert.deepStrictEqual(github.outputs, { ...onGithub, lane: 'github', selected: 'true', runner: 'ubuntu-latest' })
      const circleOnGithub = yield* select({ switchValue: 'circleci', runId: githubRunId, event: 'push' })
      assert.deepStrictEqual(circleOnGithub.outputs, { ...onGithub, lane: 'circleci', selected: 'false', runner: 'ubuntu-latest' })
      assert.include(circleOnGithub.stdout, '::notice title=CI runs on circleci::')
      const circle = yield* select({ switchValue: 'circleci', runId: circleRunId, event: 'push' })
      assert.deepStrictEqual(circle.outputs, { ...onCircle, lane: 'circleci', selected: 'false', runner: 'ubuntu-latest' })
      assert.include(circle.stdout, '::notice title=CircleCI runs a push only with [full-ci]::')
      const githubOnCircle = yield* select({ switchValue: 'github', runId: circleRunId, event: 'push' })
      assert.strictEqual(githubOnCircle.outputs.selected, 'false')
      const dispatch = yield* select({ switchValue: 'github', runId: circleRunId, event: 'workflow_dispatch' })
      assert.strictEqual(dispatch.outputs.selected, 'true')
      const sengi = yield* select({ switchValue: 'sengi', runId: githubRunId, event: 'push', env: { CI_RUNNER: sengiLabel } })
      assert.deepStrictEqual(sengi.outputs, { ...onGithub, lane: 'sengi', selected: 'true', runner: sengiLabel })
    }),
  )

  it.effect('fails on an unknown switch, or on sengi with no label, and names the fix', () =>
    Effect.gen(function* () {
      const unknown = yield* select({ switchValue: 'travis', runId: githubRunId, event: 'push' })
      assert.strictEqual(unknown.code, 1)
      assert.include(unknown.stdout, "holds 'travis'; write auto, sengi, github or circleci in it")
      assert.deepStrictEqual(unknown.outputs, {})
      const unlabelled = yield* select({ switchValue: 'sengi', runId: githubRunId, event: 'push' })
      assert.strictEqual(unlabelled.code, 1)
      assert.include(unlabelled.stdout, 'the CI_RUNNER repository variable is unset')
    }),
  )

  it.effect('auto runs on Sengi while it places jobs, and CircleCI stays out', () =>
    Effect.gen(function* () {
      const api = history({ run7: [ranOnSengi] })
      const github = yield* select({ switchValue: 'auto', runId: githubRunId, event: 'push', env: { CI_RUNNER: sengiLabel }, api })
      assert.deepStrictEqual(github.outputs, { ...onGithub, lane: 'sengi', selected: 'true', runner: sengiLabel })
      const circle = yield* select({ switchValue: 'auto', runId: circleRunId, event: 'push', env: { CI_LANE_GITHUB_TOKEN: 'owner-token' }, api })
      assert.deepStrictEqual(circle.outputs, { ...onCircle, lane: 'sengi', selected: 'false', runner: 'ubuntu-latest' })
    }),
  )

  it.effect('a Sengi job queued past the limit sends auto to GitHub-hosted and cancels the stuck run', () =>
    Effect.gen(function* () {
      const api = history({ run7: [stuckOnSengi], run8: [ranOnSengi] })
      const result = yield* select({ switchValue: 'auto', runId: githubRunId, event: 'push', env: { CI_RUNNER: sengiLabel }, api })
      assert.deepStrictEqual(result.outputs, { ...onGithub, lane: 'github', selected: 'true', runner: 'ubuntu-latest' })
      assert.include(result.stdout, '::notice title=stuck run cancelled::run 7 waited over 5 min')
      const young = yield* select({
        switchValue: 'auto',
        runId: githubRunId,
        event: 'push',
        env: { CI_RUNNER: sengiLabel, CI_QUEUE_LIMIT_MINUTES: '30' },
        api,
      })
      assert.strictEqual(young.outputs.lane, 'sengi', 'a job queued under the limit is not evidence yet')
    }),
  )

  it.effect('Sengi stuck and GitHub refusing its runners sends auto to CircleCI on both providers', () =>
    Effect.gen(function* () {
      const api = history({ run7: [stuckOnSengi, refusedOnGithub] })
      const github = yield* select({ switchValue: 'auto', runId: githubRunId, event: 'push', env: { CI_RUNNER: sengiLabel }, api })
      assert.deepStrictEqual(github.outputs, { ...onGithub, lane: 'circleci', selected: 'false', runner: 'ubuntu-latest' })
      const circle = yield* select({ switchValue: 'auto', runId: circleRunId, event: 'workflow_dispatch', env: { CI_LANE_GITHUB_TOKEN: 'owner-token' }, api })
      assert.deepStrictEqual(circle.outputs, { ...onCircle, lane: 'circleci', selected: 'true', runner: 'ubuntu-latest' })
      const blind = yield* select({ switchValue: 'auto', runId: circleRunId, event: 'push', api })
      assert.strictEqual(blind.outputs.selected, 'false')
      assert.include(blind.stdout, 'add CI_LANE_GITHUB_TOKEN to the CircleCI project')
    }),
  )

  it.effect("billed GitHub minutes inside the reserve count as spent; last month's stuck Sengi job does not", () =>
    Effect.gen(function* () {
      const usage = JSON.stringify({ usageItems: [{ product: 'actions', sku: 'actions_linux', unitType: 'Minutes', quantity: 1950 }] })
      const spent = yield* select({
        switchValue: 'auto',
        runId: githubRunId,
        event: 'push',
        env: { CI_RUNNER: sengiLabel, CI_LANE_GITHUB_TOKEN: 'owner-token' },
        api: { ...history({ run7: [stuckOnSengi] }), 'users/o/settings/billing/usage': usage },
      })
      assert.strictEqual(spent.outputs.lane, 'circleci')
      const lastMonth = job({
        labels: [sengiLabel],
        runner: '',
        created: '2026-10-31T23:00:00Z',
        status: 'completed',
        conclusion: 'cancelled',
        completed: '2026-11-01T02:00:00Z',
      })
      const renewed = yield* select({
        switchValue: 'auto',
        runId: githubRunId,
        event: 'push',
        env: { CI_RUNNER: sengiLabel },
        api: history({ run7: [lastMonth] }),
      })
      assert.deepStrictEqual(renewed.outputs, { ...onGithub, lane: 'sengi', selected: 'true', runner: sengiLabel })
    }),
  )

  it.effect('skips a push to main once main moved past it, and runs it while it is the head or the head is unknown', () =>
    Effect.gen(function* () {
      const superseded = yield* select({
        switchValue: 'github',
        runId: githubRunId,
        event: 'push',
        env: onMain,
        api: { 'repos/o/r/commits/main': 'b'.repeat(40) },
      })
      assert.strictEqual(superseded.outputs.selected, 'false')
      assert.include(superseded.stdout, '::notice title=superseded::')
      const current = yield* select({ switchValue: 'github', runId: githubRunId, event: 'push', env: onMain, api: { 'repos/o/r/commits/main': builtSha } })
      assert.strictEqual(current.outputs.selected, 'true')
      const unknown = yield* select({ switchValue: 'github', runId: githubRunId, event: 'push', env: onMain })
      assert.strictEqual(unknown.outputs.selected, 'true')
      const dispatch = yield* select({
        switchValue: 'github',
        runId: githubRunId,
        event: 'workflow_dispatch',
        env: onMain,
        api: { 'repos/o/r/commits/main': 'b'.repeat(40) },
      })
      assert.strictEqual(dispatch.outputs.selected, 'true')
    }),
  )

  it.effect('a CircleCI push skips every job unless its tip carries [full-ci], and GitHub still runs its pushes', () =>
    Effect.gen(function* () {
      const plain = yield* select({ switchValue: 'circleci', runId: circleRunId, event: 'push', env: onMain, commit: 'feat: a landing' })
      assert.strictEqual(plain.outputs.selected, 'false')
      assert.include(plain.stdout, '::notice title=CircleCI runs a push only with [full-ci]::')
      const forced = yield* select({ switchValue: 'circleci', runId: circleRunId, event: 'push', env: onMain, commit: 'feat: a landing [full-ci]' })
      assert.strictEqual(forced.outputs.selected, 'true')
      const github = yield* select({ switchValue: 'github', runId: githubRunId, event: 'push', env: onMain, commit: 'feat: a landing' })
      assert.strictEqual(github.outputs.selected, 'true')
      const api = yield* select({ switchValue: 'circleci', runId: circleRunId, event: 'workflow_dispatch', env: onMain, commit: 'feat: a landing' })
      assert.strictEqual(api.outputs.selected, 'true')
    }),
  )

  it.effect('commits a switch the script accepts, gates every job after `changes` on it and places each on its runner', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      assert.oneOf((yield* fs.readFileString(`${root}.github/ci-provider`)).trim(), ['auto', 'sengi', 'github', 'circleci'])
      const workflow = yield* fs.readFileString(`${root}.github/workflows/ci.yml`)
      const jobs = workflow
        .slice(workflow.indexOf('\njobs:\n'))
        .split(/\n {2}(?=[a-z][a-z-]*:\n)/)
        .slice(1)
      const later = jobs.filter(job => !job.startsWith('changes:'))
      const name = (job: string) => job.slice(0, job.indexOf(':'))
      const ungated = later.filter(job => !/\n {4}if: .*needs\.changes\.outputs\.(selected == 'true'|provider == 'github')/.test(job)).map(name)
      // A job gated on `provider == 'github'` never runs on Sengi or CircleCI, so it may name a GitHub-hosted label itself.
      const githubOnly = (job: string) => /\n {4}if: needs\.changes\.outputs\.provider == 'github'\n/.test(job)
      const unplaced = later
        .filter(job => !githubOnly(job) && !job.includes("\n    runs-on: ${{ needs.changes.outputs.runner || 'ubuntu-latest' }}\n"))
        .map(name)
      assert.isAbove(jobs.length, 5)
      assert.deepStrictEqual(ungated, [])
      assert.deepStrictEqual(unplaced, [], 'a job reading vars.CI_RUNNER directly waits forever once Sengi is spent')
      assert.include(jobs.find(job => job.startsWith('changes:')) ?? '', '\n    runs-on: ubuntu-latest\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
