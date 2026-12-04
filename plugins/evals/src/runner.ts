import { Kernel } from '@maocode/kernel'
import { modelsList } from '@maocode/models/contracts'
import { Clock, Effect, FileSystem, Option, Path, Random, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type EvalConfig, EvalFailure, EvalRefused, type EvalResult, type evalsEstimate, type evalsRun } from './contracts.ts'
import type { EvalsOptions, EvalTask } from './options.ts'
import type { makeStore } from './store.ts'
import { builtinTasks } from './tasks.ts'

type Plan = typeof evalsEstimate.input.Type

/** What a run reads of `mao chat --json` and `usage.report`: the settled state, its thread, and the thread's spend. */
const RunSummary = Schema.Struct({ threadId: Schema.String, state: Schema.String, reason: Schema.NullOr(Schema.String) })
const UsageGroups = Schema.Struct({
  groups: Schema.Array(Schema.Struct({ costMicros: Schema.Number, inputTokens: Schema.Number, outputTokens: Schema.Number })),
})
const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(RunSummary))
const decodeUsage = Schema.decodeUnknownEffect(Schema.fromJsonString(UsageGroups))

/** The first line a refused or crashed `mao` printed, from its JSON envelope when it wrote one. */
const Envelope = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))
const firstLine = (stderr: string) =>
  Option.match(Schema.decodeUnknownOption(Envelope)(stderr.trim()), {
    onNone: () => stderr.trim().split('\n').at(-1) ?? '',
    onSome: envelope => envelope.error.message,
  })

interface RunCell {
  readonly task: EvalTask
  readonly config: EvalConfig
  readonly attempt: number
  readonly estimateMicros: number | null
}

/** Micro-dollars for a token guess at a price in micro-dollars per million tokens. */
const priced = (guess: EvalTask['tokenGuess'], price: { readonly inputPerMillion: number; readonly outputPerMillion: number }) =>
  Math.ceil((guess.input * price.inputPerMillion + guess.output * price.outputPerMillion) / 1_000_000)

/**
 * Plans, gates and runs evals. A run is one task under one configuration: a fresh scratch directory holds its home and
 * workspace, `mao` runs in it (a budget first, then one turn, then its usage), the files it left are compared with the
 * task's, and the directory is removed whatever happened.
 */
interface RunnerServices {
  readonly options: EvalsOptions
  readonly store: ReturnType<typeof makeStore>
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
}

export const makeRunner = (services: RunnerServices) => {
  const options = services.options
  const fs = services.fs
  const path = services.path
  const tasks = options.tasks ?? builtinTasks
  const cli = options.cli ?? { command: 'mao', args: [] }

  const plan = Effect.fn('eval plan')(function* (input: Plan) {
    const kernel = yield* Kernel
    const chosen = input.tasks === undefined ? tasks : input.tasks.map(id => tasks.find(task => task.id === id))
    const missing = (input.tasks ?? []).filter(id => !tasks.some(task => task.id === id))
    if (missing.length > 0)
      return yield* new EvalRefused({
        message: `no eval task is called ${missing.join(', ')}`,
        hint: `Use one of ${tasks.map(task => task.id).join(', ')} (\`mao evals tasks\`).`,
      })
    const dry = input.dry === true
    const listed = dry || Option.isNone(yield* Effect.option(kernel.operation(modelsList.id))) ? [] : yield* kernel.invoke(modelsList, {})
    const refusals: Array<string> = []
    const cells = chosen.flatMap(task =>
      task === undefined
        ? []
        : input.configs.flatMap(config =>
            Array.from({ length: input.repeats ?? 1 }, (_, attempt): RunCell => {
              if (dry) return { task, config, attempt, estimateMicros: 0 }
              const price = listed.find(model => model.id === config.model)?.price ?? null
              return { task, config, attempt, estimateMicros: price === null ? null : priced(task.tokenGuess, price) }
            }),
          ),
    )
    for (const config of input.configs) {
      if (dry) continue
      if (config.model === undefined) refusals.push(`configuration ${config.label} names no model: a real run needs one (or run it dry)`)
      else if (cells.some(cell => cell.config === config && cell.estimateMicros === null))
        refusals.push(
          `${config.model} has no known price, so its runs cannot be gated: give it one under plugins.builtin.models.config.prices (\`mao config set\`), or run it dry`,
        )
    }
    const over = cells.filter(cell => (cell.estimateMicros ?? 0) > input.budgetMicros)
    if (over.length > 0)
      refusals.push(`${over.length} run(s) are estimated above the per-run budget of ${input.budgetMicros} µ$: raise budgetMicros or drop them`)
    const totalMicros = cells.reduce((sum, cell) => sum + (cell.estimateMicros ?? 0), 0)
    return { cells, refusals, totalMicros }
  })

  const estimate = (input: Plan) =>
    Effect.map(plan(input), planned => ({
      runs: planned.cells.map(cell => ({ task: cell.task.id, config: cell.config.label, estimateMicros: cell.estimateMicros })),
      totalMicros: planned.totalMicros,
      budgetMicros: input.budgetMicros,
      refusals: planned.refusals,
    }))

  /** `mao <args>` on one scratch home, its two streams and exit code collected. */
  const mao = (args: ReadonlyArray<string>, place: { readonly cwd: string; readonly home: string; readonly script: string | undefined }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* services.spawner.spawn(
          ChildProcess.make(cli.command, [...cli.args, ...args], {
            cwd: place.cwd,
            env: { MAOCODE_HOME: place.home, MAOCODE_SCRIPTED_MODEL: place.script, NO_COLOR: '1' },
            extendEnv: true,
            stdout: 'pipe',
            stderr: 'pipe',
            forceKillAfter: '1 second',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode }
      }),
    ).pipe(
      Effect.mapError(
        error =>
          new EvalFailure({
            message: `could not start ${cli.command}: ${error.message}`,
            hint: 'Install maocode so `mao` is on PATH, or point the plugin at it: `mao config set plugins.builtin.evals.config.cli \'{"command":"/path/to/mao","args":[]}\'`.',
          }),
      ),
      Effect.withSpan('eval mao run', { attributes: { command: args[0] ?? '' } }),
    )

  /** The files that differ from the task's expectation, by name: empty when the run passed. */
  const differences = (workspace: string, expect: EvalTask['expect']) =>
    Effect.gen(function* () {
      const differ: Array<string> = []
      for (const [file, content] of Object.entries(expect)) {
        const actual = yield* fs.readFileString(path.join(workspace, file)).pipe(Effect.option)
        if (Option.isNone(actual)) differ.push(`${file} is missing`)
        else if (actual.value !== content) differ.push(`${file} differs from the expected contents`)
      }
      return differ
    })

  const runOne = (input: { readonly evalId: string; readonly cell: RunCell; readonly dry: boolean; readonly budgetMicros: number }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cell = input.cell
        const started = yield* Clock.currentTimeMillis
        const root = yield* fs.makeTempDirectoryScoped({ prefix: `eval-${input.evalId}-`, directory: options.scratchRoot })
        const home = path.join(root, 'home')
        const workspace = path.join(root, 'workspace')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.makeDirectory(workspace, { recursive: true })
        for (const [file, content] of Object.entries(cell.task.files)) {
          yield* fs.makeDirectory(path.dirname(path.join(workspace, file)), { recursive: true })
          yield* fs.writeFileString(path.join(workspace, file), content)
        }
        const script = input.dry ? path.join(root, 'script.json') : undefined
        if (script !== undefined) yield* fs.writeFileString(script, JSON.stringify(cell.task.script))
        const place = { cwd: workspace, home, script }
        // The hard budget lives in the run's own home: the budgets plugin refuses a model call past it.
        yield* mao(
          [
            'budgets',
            'set',
            'eval-run',
            '--scope',
            'installation',
            '--metric',
            'costMicros',
            '--window',
            'total',
            '--limit',
            String(input.budgetMicros),
            '--json',
          ],
          place,
        )
        if (cell.config.preset !== undefined) yield* mao(['presets', 'set', cell.config.preset, '--json'], place)
        const model = input.dry || cell.config.model === undefined ? [] : ['--model', cell.config.model]
        const turn = yield* mao(['chat', cell.task.prompt, '--yes', '--json', ...model], place)
        const summary = yield* decodeSummary(turn.stdout).pipe(Effect.option)
        const usage = Option.isNone(summary)
          ? { costMicros: 0, inputTokens: 0, outputTokens: 0 }
          : yield* mao(['ops', 'run', 'usage.report', '--input', JSON.stringify({ groupBy: 'thread', thread: summary.value.threadId }), '--json'], place).pipe(
              Effect.flatMap(read => decodeUsage(read.stdout)),
              Effect.map(report => ({
                costMicros: report.groups.reduce((sum, group) => sum + group.costMicros, 0),
                inputTokens: report.groups.reduce((sum, group) => sum + group.inputTokens, 0),
                outputTokens: report.groups.reduce((sum, group) => sum + group.outputTokens, 0),
              })),
              Effect.orElseSucceed(() => ({ costMicros: 0, inputTokens: 0, outputTokens: 0 })),
            )
        const differ = yield* differences(workspace, cell.task.expect)
        const state = Option.match(summary, { onNone: () => undefined, onSome: value => value.state })
        const detail =
          state === undefined
            ? `the turn did not run: ${firstLine(turn.stderr)}`
            : state === 'completed'
              ? differ.join('; ')
              : `the turn ended ${state}${differ.length === 0 ? '' : `; ${differ.join('; ')}`}`
        const ended = yield* Clock.currentTimeMillis
        const result: EvalResult = {
          evalId: input.evalId,
          at: started,
          task: cell.task.id,
          config: cell.config.label,
          model: cell.config.model ?? null,
          preset: cell.config.preset ?? null,
          attempt: cell.attempt,
          dry: input.dry,
          pass: state === 'completed' && differ.length === 0,
          detail,
          ...usage,
          millis: ended - started,
          budgetMicros: input.budgetMicros,
        }
        return result
      }),
    ).pipe(
      Effect.catchTag('PlatformError', error =>
        Effect.fail(
          new EvalFailure({
            message: `a scratch directory failed: ${error.message}`,
            hint: 'Check the scratch root is writable (plugins.builtin.evals.config.scratchRoot), then retry.',
          }),
        ),
      ),
      Effect.withSpan('eval task run', { attributes: { task: input.cell.task.id, config: input.cell.config.label, dry: input.dry } }),
    )

  const summarize = (results: ReadonlyArray<EvalResult>) =>
    [...new Set(results.map(result => result.config))].map(config => {
      const rows = results.filter(result => result.config === config)
      const sum = (pick: (row: EvalResult) => number) => rows.reduce((total, row) => total + pick(row), 0)
      return {
        config,
        runs: rows.length,
        passed: rows.filter(row => row.pass).length,
        costMicros: sum(row => row.costMicros),
        inputTokens: sum(row => row.inputTokens),
        outputTokens: sum(row => row.outputTokens),
        millis: sum(row => row.millis),
      }
    })

  const run = Effect.fn('evals run')(function* (input: typeof evalsRun.input.Type) {
    const planned = yield* plan(input)
    if (planned.refusals.length > 0)
      return yield* new EvalRefused({
        message: `the eval was not started: ${planned.refusals.join('; ')}`,
        hint: 'Check the plan and its cost with evals.estimate (`mao evals estimate`) first.',
      })
    if (planned.totalMicros > input.acceptTotalMicros)
      return yield* new EvalRefused({
        message: `the eval is estimated at ${planned.totalMicros} µ$, above the ${input.acceptTotalMicros} µ$ accepted`,
        hint: `Accept the estimate with acceptTotalMicros: ${planned.totalMicros} (\`--accept-total-micros ${planned.totalMicros}\`), or drop tasks or configurations.`,
      })
    const evalId = `${(yield* Clock.currentTimeMillis).toString(36)}-${(yield* Random.nextIntBetween(0, 36 ** 4)).toString(36)}`
    yield* Effect.annotateCurrentSpan({ evalId, runs: planned.cells.length })
    // One run at a time, so wall times compare and two runs never compete for the machine.
    const results = yield* Effect.forEach(planned.cells, (cell, seq) =>
      Effect.tap(runOne({ evalId, cell, dry: input.dry === true, budgetMicros: input.budgetMicros }), result => services.store.record(result, seq)),
    )
    return { evalId, results, summary: summarize(results) }
  })

  const read = Effect.fn('eval results read')(function* (input: { readonly evalId?: string }) {
    const evalId = input.evalId ?? (yield* services.store.newest)
    if (evalId === null) return { evalId: null, results: [], summary: [] }
    const results = yield* services.store.results(evalId)
    return { evalId, results, summary: summarize(results) }
  })

  return { tasks, estimate, run, read }
}
