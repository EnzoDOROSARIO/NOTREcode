import { Clock, Console, Duration, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { exitCodes } from './jj.ts'
import type { LandSelection } from './selection.ts'

/**
 * The gates a land must clear, each read structurally: a process exit code for typecheck, lint, format, docs, the map,
 * features and obvious, and vitest's own JSON report for tests (never a `grep` over human output). A test that failed in
 * the batch and passes alone is `FLAKY_UNDER_LOAD`: the commit is not proven, so the land refuses unless the lead accepts
 * the flake by name.
 */

export class GatesFailed extends Schema.TaggedError<GatesFailed>()('GatesFailed', {
  message: Schema.String,
  hint: Schema.String,
  failures: Schema.Array(Schema.String),
  code: Schema.Int,
}) {}

export interface GateOutcome {
  readonly name: string
  readonly ok: boolean
  readonly millis: number
  readonly detail: string
}

interface Gate {
  readonly name: string
  readonly command: ReadonlyArray<string>
  readonly timeout: Duration.Input
  readonly hint: string
}

/**
 * `regen` replaces `docs` plus `sdk` once `node --run regen` exists (chunk A); until then the same coverage runs as two
 * separate checks, as the landing checklist has it.
 */
const gateList = (input: Pick<GatesInput, 'regen' | 'budgetRange'>): ReadonlyArray<Gate> => [
  {
    name: 'budget-ratchet',
    command: ['node', `${import.meta.dirname}/../caps-ratchet/main.ts`, input.budgetRange.base, input.budgetRange.tip],
    timeout: '120 seconds',
    hint: 'Lower the budgets or explain each justified increase in a Budget-Raise: <reason> trailer.',
  },
  { name: 'typecheck', command: ['node', '--run', 'typecheck'], timeout: '600 seconds', hint: 'Fix the type errors it printed.' },
  { name: 'lint', command: ['node', '--run', 'lint'], timeout: '900 seconds', hint: 'Fix the findings; never raise a cap in tooling/lint-ratchet/caps.json.' },
  { name: 'fmt', command: ['node', '--run', 'fmt:check'], timeout: '300 seconds', hint: 'Run `node --run fmt`.' },
  ...(input.regen
    ? [
        {
          name: 'regen',
          command: ['node', '--run', 'regen', '--', '--check'],
          timeout: '900 seconds',
          hint: 'Run `node --run regen`, then land again; generated files are regenerated, never merged.',
        } satisfies Gate,
      ]
    : [
        { name: 'docs', command: ['node', 'docs/src/main.ts', 'check'], timeout: '600 seconds', hint: 'Run `node --run docs:build`.' } satisfies Gate,
        { name: 'sdk', command: ['node', '--run', 'sdk:gen', '--', '--check'], timeout: '300 seconds', hint: 'Run `node --run sdk:gen`.' } satisfies Gate,
      ]),
  {
    name: 'map',
    command: ['node', 'verification/src/scratch/main.ts', 'map', '--check'],
    timeout: '600 seconds',
    hint: 'Run `node --run map --fix` for registry columns, then fill the cli and evidence cells by hand.',
  },
  { name: 'features', command: ['node', '--run', 'features:check'], timeout: '600 seconds', hint: 'A features.json names a file it cannot find: update it.' },
  {
    name: 'obvious',
    command: ['node', '--run', 'obvious:check'],
    timeout: '600 seconds',
    hint: 'Run `node --run obvious:check -- --update` or fix the surface it names.',
  },
]

const limited = (text: string, limit = 12) => {
  const lines = text
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0)
  return lines.slice(Math.max(0, lines.length - limit)).join('\n')
}

interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/** One child process, bounded by a timeout; a timeout kills it and reports `timedOut`, never a code of 0. */
const runCommand = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const run = Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 'unbounded',
      })
      const finished = yield* run.pipe(Effect.timeoutOption(input.timeout))
      return yield* Option.match(finished, {
        onNone: (): Effect.Effect<CommandResult> => Effect.succeed({ code: -1, stdout: '', stderr: '', timedOut: true }),
        onSome: ([code, stdout, stderr]) => Effect.succeed({ code: Number(code), stdout, stderr, timedOut: false }),
      })
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error =>
      Effect.fail(
        new GatesFailed({
          message: `Could not start \`${input.command}\`: ${error.message}`,
          hint: 'Check that the tool is installed and on PATH inside the land workspace.',
          failures: [],
          code: exitCodes.gates,
        }),
      ),
    ),
  )

const runGate = (input: { readonly gate: Gate; readonly cwd: string; readonly env?: Record<string, string | undefined> | undefined }) =>
  Effect.gen(function* () {
    const [command = '', ...args] = input.gate.command
    const started = yield* Clock.currentTimeMillis
    const result = yield* runCommand({ command, args, cwd: input.cwd, env: input.env, timeout: input.gate.timeout })
    const millis = (yield* Clock.currentTimeMillis) - started
    const ok = result.code === 0 && !result.timedOut
    const detail = ok
      ? ''
      : result.timedOut
        ? `timed out after ${String(input.gate.timeout)}`
        : limited(result.stderr === '' ? result.stdout : `${result.stdout}\n${result.stderr}`)
    return { name: input.gate.name, ok, millis, detail } satisfies GateOutcome
  })

const assertionSchema = Schema.Struct({
  fullName: Schema.String,
  status: Schema.String,
  failureMessages: Schema.optional(Schema.Array(Schema.String)),
})

const fileResultSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  assertionResults: Schema.Array(assertionSchema),
})

/** vitest's `--reporter=json` report, the only thing a land reads about a test run. */
export const testReportSchema = Schema.Struct({
  success: Schema.Boolean,
  numTotalTests: Schema.Number,
  numFailedTests: Schema.Number,
  testResults: Schema.Array(fileResultSchema),
})

type TestReport = typeof testReportSchema.Type

interface TestRun {
  readonly label: string
  readonly report: TestReport
  readonly failedFiles: ReadonlyArray<string>
  readonly millis: number
}

/** Files with a failed assertion, or with a suite-level failure (an import that throws) and no assertion results. */
const failingFilesOf = (report: TestReport): ReadonlyArray<string> =>
  report.testResults.filter(file => file.status !== 'passed' || file.assertionResults.some(assertion => assertion.status === 'failed')).map(file => file.name)

const failureLinesOf = (report: TestReport): ReadonlyArray<string> =>
  report.testResults.flatMap(file =>
    file.assertionResults
      .filter(assertion => assertion.status === 'failed')
      .map(assertion => `${file.name}: ${assertion.fullName}\n${limited((assertion.failureMessages ?? []).join('\n'), 6)}`),
  )

/** `n/m tests passed`, the only test number a land reports. */
const describeReport = (report: TestReport) => `${report.numTotalTests - report.numFailedTests}/${report.numTotalTests} tests passed`

/** One vitest invocation, structurally: the JSON report or a loud refusal, never an exit code alone. */
const runVitest = (input: {
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly label: string
  readonly args: ReadonlyArray<string>
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped()
      const reportFile = path.join(scratch, 'report.json')
      const started = yield* Clock.currentTimeMillis
      const result = yield* runCommand({
        command: 'pnpm',
        args: ['exec', 'vitest', ...input.args, '--reporter=json', `--outputFile=${reportFile}`],
        cwd: input.cwd,
        env: input.env,
        timeout: input.timeout,
      })
      const millis = (yield* Clock.currentTimeMillis) - started
      const written = yield* fs.exists(reportFile)
      if (!written) {
        return yield* new GatesFailed({
          message: `\`vitest ${input.label}\` wrote no JSON report and exited ${result.code}${result.timedOut ? ' (timed out)' : ''}.`,
          hint: `Run \`pnpm exec vitest ${input.args.join(' ')}\` in ${input.cwd} to see its own error.`,
          failures: [limited(result.stderr === '' ? result.stdout : result.stderr)],
          code: exitCodes.gates,
        })
      }
      const text = yield* fs.readFileString(reportFile)
      const report = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(testReportSchema))(text).pipe(
        Effect.mapError(
          error =>
            new GatesFailed({
              message: `\`vitest ${input.label}\` wrote a report this tool cannot read: ${error.message}`,
              hint: 'A vitest upgrade may have changed the JSON reporter; keep the report fields this tool decodes in sync.',
              failures: [limited(text, 4)],
              code: exitCodes.gates,
            }),
        ),
      )
      return { label: input.label, report, failedFiles: failingFilesOf(report), millis } satisfies TestRun
    }),
  )

const relativeTo = (cwd: string, file: string) => (file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file)

/** What a single-file rerun still reports as failing: empty means the file passes alone. */
const runVitestFailures = (run: TestRun) => (run.failedFiles.length === 0 ? [] : failureLinesOf(run.report))

/**
 * A failure in the batch is a `FLAKY_UNDER_LOAD` when the file passes alone; anything that still fails alone is a red
 * land. `rerun` returns the failures the isolated run reported (empty: it passed).
 */
const classifyReruns = <E, R>(input: {
  readonly failedFiles: ReadonlyArray<string>
  readonly rerun: (file: string) => Effect.Effect<ReadonlyArray<string>, E, R>
}) =>
  Effect.gen(function* () {
    const flaky: Array<string> = []
    const stillFailing: Array<string> = []
    for (const file of input.failedFiles) {
      const failures = yield* input.rerun(file)
      yield* Console.error(`land: ${file} failed in the batch; alone it ${failures.length === 0 ? 'passes' : 'still fails'}`)
      if (failures.length === 0) flaky.push(file)
      else stillFailing.push(...failures)
    }
    return { flaky, stillFailing }
  })

interface TestsInput {
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  /** The test paths the lead typed on the command line. */
  readonly files: ReadonlyArray<string>
  /** Files the stack changed, for `vitest related`. Empty skips the affected run. */
  readonly changedFiles: ReadonlyArray<string>
  readonly acceptFlaky: boolean
  /** Which projects run here, which tests always run, and where the heavy suites went. */
  readonly selection: LandSelection
  readonly timeout?: Duration.Input | undefined
}

interface TestsOutcome {
  readonly outcomes: ReadonlyArray<GateOutcome>
  readonly flaky: ReadonlyArray<string>
}

const testArgs = (input: {
  readonly label: string
  readonly files: ReadonlyArray<string>
  readonly projects: ReadonlyArray<string>
  readonly extra: ReadonlyArray<string>
}) => {
  const filters = input.projects.flatMap(project => ['--project', project])
  return input.label === 'related'
    ? ['related', ...input.files, '--run', ...filters, '--passWithNoTests', ...input.extra]
    : ['run', ...input.files, ...filters, ...input.extra]
}

/**
 * The batch the lead asked for, plus the always-run tests and the tests `vitest related` selects for what the stack
 * touched. A failing file is rerun alone: it passes alone, it is `FLAKY_UNDER_LOAD` and, unless accepted, the land
 * refuses; it fails alone, the land is red.
 */
const runTests = (input: TestsInput) =>
  Effect.gen(function* () {
    const timeout = input.timeout ?? '3600 seconds'
    const batch = yield* runVitest({
      cwd: input.cwd,
      env: input.env,
      label: input.files.length > 0 ? `lead paths (${input.files.length})` : 'batch',
      args: testArgs({ label: 'batch', files: [...input.files, ...input.selection.alwaysRun], projects: input.selection.projects, extra: [] }),
      timeout,
    })
    const affected =
      input.changedFiles.length === 0
        ? undefined
        : yield* runVitest({
            cwd: input.cwd,
            env: input.env,
            label: 'related',
            args: testArgs({ label: 'related', files: input.changedFiles, projects: input.selection.projects, extra: [] }),
            timeout,
          })
    const failed = [
      ...new Set([...batch.failedFiles.map(file => relativeTo(input.cwd, file)), ...(affected?.failedFiles ?? []).map(file => relativeTo(input.cwd, file))]),
    ]
    const outcomes: Array<GateOutcome> = [
      { name: 'tests', ok: batch.failedFiles.length === 0, millis: batch.millis, detail: describeReport(batch.report) },
      ...(affected === undefined
        ? []
        : [
            {
              name: 'affected',
              ok: affected.failedFiles.length === 0,
              millis: affected.millis,
              detail: `${describeReport(affected.report)}, ${affected.report.testResults.length} file(s) selected by vitest related`,
            } satisfies GateOutcome,
          ]),
    ]
    if (failed.length === 0) return { outcomes, flaky: [] } satisfies TestsOutcome
    const { flaky, stillFailing } = yield* classifyReruns({
      failedFiles: failed,
      rerun: file =>
        Effect.map(
          runVitest({
            cwd: input.cwd,
            env: input.env,
            label: `rerun ${file}`,
            args: testArgs({ label: 'batch', files: [file], projects: input.selection.projects, extra: [] }),
            timeout,
          }),
          rerun => {
            const failures = runVitestFailures(rerun)
            return failures
          },
        ),
    })
    if (stillFailing.length > 0) {
      return yield* new GatesFailed({
        message: `${stillFailing.length} test failure(s) reproduce outside the batch load.`,
        hint: 'Fix them: this is a red land, not a flake. Running the file alone (`pnpm exec vitest run <file>`) shows the same failure.',
        failures: stillFailing,
        code: exitCodes.gates,
      })
    }
    if (flaky.length > 0 && !input.acceptFlaky) {
      return yield* new GatesFailed({
        message: `FLAKY_UNDER_LOAD: ${flaky.length} file(s) failed in the batch and passed alone.`,
        hint: 'The commit is not proven under load. Rerun the land on a quieter machine, or pass --accept-flaky to land anyway and record it.',
        failures: flaky.map(file => `FLAKY_UNDER_LOAD ${file}`),
        code: exitCodes.gates,
      })
    }
    return { outcomes, flaky } satisfies TestsOutcome
  })

interface GatesInput extends TestsInput {
  readonly budgetRange: { readonly base: string; readonly tip: string }
  readonly regen: boolean
}

interface GatesOutcome {
  readonly outcomes: ReadonlyArray<GateOutcome>
  readonly flaky: ReadonlyArray<string>
}

/**
 * The heavy suite's gate: on the configured remote workers the whole system project runs as one shard per worker, so no
 * file filter is needed and `--passWithNoTests` keeps a thin shard green. On this machine it runs as a project, which is
 * what `--local-heavy` selected.
 */
const heavyGate = (selection: LandSelection): ReadonlyArray<Gate> =>
  selection.heavy === 'remote'
    ? [
        {
          name: 'remote-system',
          command: ['node', '--run', 'test:remote', '--', 'system'],
          timeout: '3600 seconds',
          hint: 'Configure the workers (verification/README.md), or pass --local-heavy to run system here, or --no-push to land nothing.',
        },
      ]
    : []

/** Every gate, then the tests: static gates run three at a time, their output printed in a fixed order. */
const runAll = (input: GatesInput) =>
  Effect.gen(function* () {
    const gates = gateList(input)
    if (input.selection.notice !== '') yield* Console.error(input.selection.notice)
    const outcomes = yield* Effect.forEach(
      gates,
      gate => Effect.map(runGate({ gate, cwd: input.cwd, env: input.env }), outcome => ({ gate, outcome })).pipe(Effect.map(({ outcome }) => outcome)),
      { concurrency: 3 },
    )
    const failed = outcomes.filter(outcome => !outcome.ok)
    if (failed.length > 0) {
      return yield* new GatesFailed({
        message: `${failed.length} of ${outcomes.length} gates failed: ${failed.map(outcome => outcome.name).join(', ')}.`,
        hint: 'Fix each one; the land never pushes a red tree. `--no-push` leaves the work here if you only wanted the report.',
        failures: failed.map(outcome => `${outcome.name}: ${outcome.detail}`),
        code: exitCodes.gates,
      })
    }
    const tests = yield* runTests(input)
    const heavy = yield* Effect.forEach(heavyGate(input.selection), gate => runGate({ gate, cwd: input.cwd, env: input.env }), {
      concurrency: 1,
    })
    const heavyFailed = heavy.filter(outcome => !outcome.ok)
    if (heavyFailed.length > 0) {
      return yield* new GatesFailed({
        message: `${heavyFailed.map(outcome => outcome.name).join(', ')} failed.`,
        hint: 'The unit half is green; the system suite is not. Fix it, or rerun with --no-push to keep the work here.',
        failures: heavyFailed.map(outcome => `${outcome.name}: ${outcome.detail}`),
        code: exitCodes.gates,
      })
    }
    return { outcomes: [...outcomes, ...tests.outcomes, ...heavy], flaky: tests.flaky } satisfies GatesOutcome
  })

/** Every gate this tool runs, in one namespace: definitions, the runner, report parsing and flakes. */
export const Gates = {
  gateList,
  runCommand,
  failingFilesOf,
  describeReport,
  runVitest,
  classifyReruns,
  runTests,
  runAll,
} as const
