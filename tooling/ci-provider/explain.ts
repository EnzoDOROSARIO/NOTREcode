import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Says what `.github/scripts/ci-provider.sh` can see, lane by lane: its free allowance (`ok`, `out`) or
 * `unknown (<reason>)` naming the env var that would make it readable and the page that creates it, so `auto` never
 * drops a lane silently (plans/work/ci-providers.md). The readings are the picker's own — this runs it in `auto` against
 * a stand-in API — so a lane explained here cannot disagree with the lane the workflow picks.
 */
type Lane = 'sengi' | 'github' | 'circleci'
type Reading = 'ok' | 'out' | 'unknown'
type Provider = 'github' | 'circleci'

const usage = 'usage: node tooling/ci-provider/explain.ts --explain'

class LaneReportFailed extends Schema.TaggedError<LaneReportFailed>()('LaneReportFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const repoOf = Effect.fn('repo of')(function* () {
  const repo = yield* Config.String('GITHUB_REPOSITORY').pipe(Config.withDefault('astahmer/notrecode'))

  return repo === '' ? 'astahmer/notrecode' : repo
})

/** Where the owner creates or stores the secret or variable a lane needs, by its env var name. */
const fixOf = (input: { readonly secret: string; readonly repo: string }) => {
  if (input.secret === 'CI_RUNNER') return `set it to the Sengi runner label at https://github.com/${input.repo}/settings/variables/actions/new`
  if (input.secret === 'GH_TOKEN') return 'create it at https://github.com/settings/tokens'
  return `create it at https://github.com/settings/tokens?type=beta with Actions: read and write and Plan: read, then store it at https://github.com/${input.repo}/settings/secrets/actions/new and https://app.circleci.com/settings/project/github/${input.repo}/environment-variables`
}

const reading = (input: { readonly lane: Lane; readonly reading: Reading; readonly report: ReportInput; readonly repo: string }) => {
  if (input.lane === 'circleci') return 'circleci ok (spends no allowance: at 0 credits CircleCI stops its own jobs)'
  if (input.reading === 'ok')
    return input.lane === 'sengi' ? 'sengi ok (a job on its label got a runner this month)' : 'github ok (no hosted job was refused this month)'
  if (input.reading === 'out')
    return input.lane === 'sengi'
      ? 'sengi out (a job on its label waited past the queue limit this month)'
      : 'github out (a hosted job was refused this month, or the billed minutes reached the reserve)'
  if (input.lane === 'sengi' && input.report.provider === 'github' && !input.report.namesSengiLabel)
    return `sengi unknown (no CI_RUNNER): ${fixOf({ secret: 'CI_RUNNER', repo: input.repo })}`
  if (!input.report.readsActions)
    return `${input.lane} unknown (no ${input.report.provider === 'circleci' ? 'CI_LANE_GITHUB_TOKEN' : 'GH_TOKEN'}): ${fixOf({
      secret: input.report.provider === 'circleci' ? 'CI_LANE_GITHUB_TOKEN' : 'GH_TOKEN',
      repo: input.repo,
    })}`
  return `${input.lane} unknown (the Actions history named no job this month)`
}

type ReportInput = {
  readonly provider: Provider
  readonly picked: Lane
  readonly readings: { readonly sengi: Reading; readonly github: Reading }
  /** The `CI_RUNNER` repository variable names a Sengi label, so GitHub can offer that lane. */
  readonly namesSengiLabel: boolean
  /** This provider holds the GitHub token the lane readings need: `GH_TOKEN` on GitHub, `CI_LANE_GITHUB_TOKEN` on CircleCI. */
  readonly readsActions: boolean
}

/** One line per lane, then the lane `auto` picks from those readings. */
const laneReport = (input: ReportInput & { readonly repo: string }): ReadonlyArray<string> => [
  reading({ lane: 'sengi', reading: input.readings.sengi, report: input, repo: input.repo }),
  reading({ lane: 'github', reading: input.readings.github, report: input, repo: input.repo }),
  reading({ lane: 'circleci', reading: 'ok', report: input, repo: input.repo }),
  `auto picks ${input.picked}`,
]

const laneOf = (value: string | undefined): Lane | undefined => (value === 'sengi' || value === 'github' || value === 'circleci' ? value : undefined)

const asReading = (value: string): Reading => (value === 'ok' || value === 'out' ? value : 'unknown')

/** Runs the picker in `auto` and reads back its four outputs plus the notice that names both GitHub lanes. */
const pickerReadings = (input: { readonly root: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped()
    const switchFile = path.join(dir, 'ci-provider')
    const output = path.join(dir, 'output')
    yield* fs.writeFileString(switchFile, 'auto\n')
    yield* fs.writeFileString(output, '')
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make('bash', [path.join(input.root, '.github/scripts/ci-provider.sh')], {
        cwd: input.root,
        stdin: 'ignore',
        // Only the two overrides: the child keeps the caller's environment (`extendEnv`), tokens included.
        env: { CI_PROVIDER_FILE: switchFile, GITHUB_OUTPUT: output },
        extendEnv: true,
      }),
    )
    const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
      concurrency: 'unbounded',
    })
    const outputs = Object.fromEntries(
      (yield* fs.readFileString(output))
        .split('\n')
        .filter(line => line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    )
    const named = /\(sengi (\w+), github (\w+)\)/.exec(stdout)
    if (Number(code) !== 0 || named === null)
      return yield* new LaneReportFailed({
        message: `the picker in auto did not report its lanes (exit ${code}): ${stdout.trim()}`,
        hint: 'Run bash .github/scripts/ci-provider.sh with CI_PROVIDER_FILE pointing at a file holding auto, and fix what it names.',
      })
    const provider = outputs['provider'] === 'circleci' ? 'circleci' : 'github'
    const picked = laneOf(outputs['lane'])
    if (picked === undefined)
      return yield* new LaneReportFailed({
        message: `the picker in auto wrote lane='${outputs['lane'] ?? ''}', which is not a lane`,
        hint: usage,
      })

    return {
      provider,
      picked,
      readings: { sengi: asReading(named[1] ?? ''), github: asReading(named[2] ?? '') },
    } satisfies Omit<ReportInput, 'namesSengiLabel' | 'readsActions'>
  }).pipe(Effect.scoped)

const explained = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const args = yield* stdio.args
  if (!args.includes('--explain'))
    return yield* new LaneReportFailed({
      message: `unexpected argument ${args.join(' ') || '(none)'}`,
      hint: `${usage} prints each lane's allowance, or unknown (<reason>) with the page that fixes it`,
    })
  const path = yield* Path.Path
  const readings = yield* pickerReadings({ root: path.resolve(import.meta.dirname, '../..') })
  const sengiLabel = yield* Config.String('CI_RUNNER').pipe(Config.withDefault(''))
  const actionsToken = yield* (readings.provider === 'circleci' ? Config.String('CI_LANE_GITHUB_TOKEN') : Config.String('GH_TOKEN')).pipe(
    Config.withDefault(''),
  )
  const report = laneReport({
    ...readings,
    namesSengiLabel: sengiLabel !== '',
    readsActions: actionsToken !== '',
    repo: yield* repoOf(),
  })
  for (const line of report) yield* Console.log(line)
})

/** A typed failure is said in two lines, once; the runtime has nothing to add to it. */
export const program = explained.pipe(
  Effect.tapError(error => Console.error(`${error.message}\n${'hint' in error ? error.hint : 'Fix what the line above names, then run it again.'}`)),
)

if (import.meta.main) NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)), { disableErrorReporting: true })
