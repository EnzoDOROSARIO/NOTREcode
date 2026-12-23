import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runProgram } from '../../vitest/run-program.ts'
import { program } from '../explain.ts'
import { jqAbsent } from './jq.ts'

/**
 * `node tooling/ci-provider/explain.ts --explain` says what the lane picker can see: each lane's allowance, or
 * `unknown (<reason>)` naming the env var the owner must set and the page that creates it, so `auto` never drops a lane
 * silently (plans/work/ci-providers.md). These run the real explainer, and the real `.github/scripts/ci-provider.sh`
 * against a `file://` stand-in for the GitHub API — the same seam ci-provider.test.ts holds the picker to.
 */
const root = new URL('../../../', import.meta.url).pathname
const repo = 'astahmer/notrecode'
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

/** Runs 7 and 8 are the stand-in API's recent `ci` runs; run 7 holds the jobs these cases read. */
const history = (jobs: ReadonlyArray<object>) => ({
  'repos/astahmer/notrecode/actions/workflows/ci.yml/runs': JSON.stringify({ workflow_runs: [{ id: 7 }, { id: 8 }] }),
  'repos/astahmer/notrecode/actions/runs/7/jobs': JSON.stringify({ jobs }),
  'repos/astahmer/notrecode/actions/runs/8/jobs': JSON.stringify({ jobs: [] }),
  'repos/astahmer/notrecode/actions/runs/7/cancel': '',
})

const run = (input: { readonly program: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(input.program, [...input.args], {
        cwd: input.cwd,
        stdin: 'ignore',
        // A clean environment: a run on CircleCI itself must not leak its own `CIRCLECI` into the GitHub cases. TMPDIR
        // still passes: the explainer writes its switch file to a temp directory, which must stay where the run's are.
        extendEnv: false,
        env: process.env.TMPDIR === undefined ? input.env : { TMPDIR: process.env.TMPDIR, ...input.env },
      }),
    )
    const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
      concurrency: 'unbounded',
    })

    return { code: Number(code), stdout }
  })

/** `--explain` on a machine with these credentials and this API history, in this process unless `start` asks for the file by path. */
const explain = (input: { readonly start?: boolean; readonly env?: Record<string, string>; readonly api?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const api = path.join(dir, 'api')
      yield* fs.makeDirectory(api, { recursive: true })
      for (const [file, text] of Object.entries(input.api ?? {})) {
        yield* fs.makeDirectory(path.dirname(path.join(api, file)), { recursive: true })
        yield* fs.writeFileString(path.join(api, file), text)
      }
      const env = {
        PATH: process.env.PATH ?? '',
        CI_LANE_NOW: String(now),
        GITHUB_API_URL: `file://${api}`,
        GITHUB_REPOSITORY: repo,
        ...input.env,
      }
      if (input.start === true) {
        return yield* run({ program: process.execPath, args: [path.join(root, 'tooling/ci-provider/explain.ts'), '--explain'], cwd: dir, env })
      }

      return yield* runProgram(program, { args: ['--explain'], cwd: dir, env: { TMPDIR: process.env.TMPDIR, ...env }, extendEnv: false })
    }),
  ).pipe(Effect.provide(NodeServices.layer))

/** The picker itself, in `auto`, so the notice it logs for an unreadable lane is what this asserts on. */
const picker = (input: { readonly env?: Record<string, string>; readonly api?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const switchFile = path.join(dir, 'ci-provider')
      const output = path.join(dir, 'output')
      const api = path.join(dir, 'api')
      yield* fs.writeFileString(switchFile, 'auto\n')
      yield* fs.writeFileString(output, '')
      for (const [file, text] of Object.entries(input.api ?? {})) {
        yield* fs.makeDirectory(path.dirname(path.join(api, file)), { recursive: true })
        yield* fs.writeFileString(path.join(api, file), text)
      }
      return yield* run({
        program: 'bash',
        args: [path.join(root, '.github/scripts/ci-provider.sh')],
        cwd: dir,
        env: {
          PATH: process.env.PATH ?? '',
          CI_PROVIDER_FILE: switchFile,
          CI_LANE_NOW: String(now),
          GITHUB_OUTPUT: output,
          GITHUB_API_URL: `file://${api}`,
          GITHUB_REPOSITORY: repo,
          GITHUB_RUN_ID: '46266026291',
          GITHUB_EVENT_NAME: 'push',
          ...input.env,
        },
      })
    }),
  ).pipe(Effect.provide(NodeServices.layer))

describe.skipIf(jqAbsent)('ci lane explain', () => {
  it.effect('names every lane, and the env var and page that would make an unreadable one readable', () =>
    Effect.gen(function* () {
      const result = yield* explain({ start: true, env: { CI_RUNNER: sengiLabel }, api: history([ranOnSengi]) })
      assert.strictEqual(result.code, 0, result.stdout)
      assert.include(result.stdout, 'sengi unknown (no GH_TOKEN)')
      assert.include(result.stdout, 'github unknown (no GH_TOKEN)')
      assert.include(result.stdout, 'https://github.com/settings/tokens')
      assert.include(result.stdout, 'circleci ok')
      assert.include(result.stdout, 'auto picks sengi')
    }),
  )

  it.effect('reads both GitHub lanes with a token, so a spent allowance is named instead of guessed', () =>
    Effect.gen(function* () {
      const result = yield* explain({
        env: { CI_RUNNER: sengiLabel, GH_TOKEN: 'job-token', CI_LANE_GITHUB_TOKEN: 'owner-token' },
        api: history([stuckOnSengi, refusedOnGithub]),
      })
      assert.strictEqual(result.code, 0, result.stdout)
      assert.include(result.stdout, 'sengi out')
      assert.include(result.stdout, 'github out')
      assert.include(result.stdout, 'circleci ok')
      assert.include(result.stdout, 'auto picks circleci')
      assert.notInclude(result.stdout, 'unknown')
      assert.notInclude(result.stdout, 'https://')
    }),
  )

  it.effect('names CI_LANE_GITHUB_TOKEN and its page from CircleCI, where no GitHub token is readable', () =>
    Effect.gen(function* () {
      const result = yield* explain({ env: { CIRCLECI: 'true' }, api: history([ranOnSengi]) })
      assert.strictEqual(result.code, 0, result.stdout)
      assert.include(result.stdout, 'sengi unknown (no CI_LANE_GITHUB_TOKEN)')
      assert.include(result.stdout, 'https://github.com/settings/tokens?type=beta')
      assert.include(result.stdout, `https://app.circleci.com/settings/project/github/${repo}/environment-variables`)
    }),
  )

  it.effect('names the CI_RUNNER variable when the Sengi label is what is missing', () =>
    Effect.gen(function* () {
      const result = yield* explain({ env: { GH_TOKEN: 'job-token' }, api: history([]) })
      assert.strictEqual(result.code, 0, result.stdout)
      assert.include(result.stdout, 'sengi unknown (no CI_RUNNER)')
      assert.include(result.stdout, `https://github.com/${repo}/settings/variables/actions/new`)
    }),
  )

  it.effect("the picker's own auto notice names the missing secret and the page that creates it", () =>
    Effect.gen(function* () {
      const result = yield* picker({ env: { CIRCLECI: 'true' }, api: history([ranOnSengi]) })
      assert.strictEqual(result.code, 0, result.stdout)
      assert.include(result.stdout, 'add CI_LANE_GITHUB_TOKEN to the CircleCI project')
      assert.include(result.stdout, `https://app.circleci.com/settings/project/github/${repo}/environment-variables`)
    }),
  )
})
