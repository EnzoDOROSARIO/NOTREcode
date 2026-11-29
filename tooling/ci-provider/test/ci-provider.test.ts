import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `.github/ci-provider` is the one switch between GitHub Actions and CircleCI: both run `.github/workflows/ci.yml`, and
 * `.github/scripts/ci-provider.sh` in its `changes` job says whether this provider runs the push. These run the real
 * script with each provider's environment, then hold the workflow to gating every later job on the answer, so one push
 * never pays two providers.
 */
const root = new URL('../../../', import.meta.url).pathname
const githubRunId = '46266026291'
const circleRunId = '5034460f-c7c4-4c43-9457-de07e2029e7b'

const select = (input: { readonly switchValue: string; readonly runId: string; readonly event: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const switchFile = path.join(dir, 'ci-provider')
      const output = path.join(dir, 'output')
      yield* fs.writeFileString(switchFile, `${input.switchValue}\n`)
      yield* fs.writeFileString(output, '')
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('bash', [path.join(root, '.github/scripts/ci-provider.sh')], {
          cwd: dir,
          stdin: 'ignore',
          // A clean environment: a run on CircleCI itself must not leak its own `CIRCLECI` into the GitHub cases.
          extendEnv: false,
          env: {
            PATH: process.env.PATH,
            CI_PROVIDER_FILE: switchFile,
            GITHUB_OUTPUT: output,
            GITHUB_RUN_ID: input.runId,
            GITHUB_EVENT_NAME: input.event,
          },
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
  )

describe('ci provider switch', () => {
  it.effect('runs on GitHub when the switch names github', () =>
    Effect.gen(function* () {
      const result = yield* select({ switchValue: 'github', runId: githubRunId, event: 'push' })
      assert.strictEqual(result.code, 0)
      assert.deepStrictEqual(result.outputs, { provider: 'github', selected: 'true' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('skips GitHub and runs CircleCI, recognised by its UUID run id, when the switch names circleci', () =>
    Effect.gen(function* () {
      const onGithub = yield* select({ switchValue: 'circleci', runId: githubRunId, event: 'push' })
      assert.deepStrictEqual(onGithub.outputs, { provider: 'github', selected: 'false' })
      assert.include(onGithub.stdout, '::notice title=CI runs on circleci::')
      const onCircle = yield* select({ switchValue: 'circleci', runId: circleRunId, event: 'push' })
      assert.deepStrictEqual(onCircle.outputs, { provider: 'circleci', selected: 'true' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('skips a CircleCI push while github is selected, but runs an explicit dispatch there', () =>
    Effect.gen(function* () {
      const push = yield* select({ switchValue: 'github', runId: circleRunId, event: 'push' })
      assert.deepStrictEqual(push.outputs, { provider: 'circleci', selected: 'false' })
      const dispatch = yield* select({ switchValue: 'github', runId: circleRunId, event: 'workflow_dispatch' })
      assert.deepStrictEqual(dispatch.outputs, { provider: 'circleci', selected: 'true' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('fails on an unknown provider and names the two values it accepts', () =>
    Effect.gen(function* () {
      const result = yield* select({ switchValue: 'travis', runId: githubRunId, event: 'push' })
      assert.strictEqual(result.code, 1)
      assert.include(result.stdout, "holds 'travis'; write github or circleci in it")
      assert.deepStrictEqual(result.outputs, {})
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('commits a switch the script accepts, and gates every job after `changes` on it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      assert.oneOf((yield* fs.readFileString(`${root}.github/ci-provider`)).trim(), ['github', 'circleci'])
      const workflow = yield* fs.readFileString(`${root}.github/workflows/ci.yml`)
      const jobs = workflow
        .slice(workflow.indexOf('\njobs:\n'))
        .split(/\n {2}(?=[a-z][a-z-]*:\n)/)
        .slice(1)
      const ungated = jobs
        .filter(job => !job.startsWith('changes:'))
        .filter(job => !/\n {4}if: .*needs\.changes\.outputs\.(selected == 'true'|provider == 'github')/.test(job))
        .map(job => job.slice(0, job.indexOf(':')))
      assert.isAbove(jobs.length, 5)
      assert.deepStrictEqual(ungated, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
