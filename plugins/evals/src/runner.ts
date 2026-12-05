import { Kernel } from '@maocode/kernel'
import { modelsList } from '@maocode/models/contracts'
import { Clock, Data, Effect, FileSystem, Option, Path, Random, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type EvalConfig, EvalFailure, EvalRefused, type EvalResult, type evalsEstimate, type evalsRun } from './contracts.ts'
import { judgeGuessMicros, makeJudge } from './judge.ts'
import type { EvalAccount, EvalsOptions, EvalTask } from './options.ts'
import { type Judge, makeScorers } from './scorers.ts'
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
/** What a judge reads of `threads.export`: the agent's messages, whose last text is its final reply. */
const ThreadExport = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      author: Schema.Struct({ kind: Schema.String }),
      parts: Schema.Array(Schema.Struct({ _tag: Schema.String, text: Schema.optionalKey(Schema.String) })),
    }),
  ),
})
const decodeExport = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadExport))

const judgesOf = (task: EvalTask) => task.scorers.filter(scorer => scorer.type === 'judge').length
const noJudge: Judge = () => Effect.succeed({ score: 0, reason: 'not judged: the eval has no judge model' })

/**
 * What a refused or crashed `mao` said: its JSON envelope's message, else its last line. A failed turn prints progress
 * lines before the envelope, so the envelope is the last line, not the whole stream.
 */
const Envelope = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))
export const failureLine = (stderr: string) => {
  const last = stderr.trim().split('\n').at(-1) ?? ''
  return Option.match(Schema.decodeUnknownOption(Envelope)(last), { onNone: () => last, onSome: envelope => envelope.error.message })
}

/** Where each CLI reads its login inside a maocode profile (the ai-accounts drivers' environment for that kind). */
const credentialPaths = {
  codex: 'auth.json',
  opencode: 'data/opencode/auth.json',
  claude: '.credentials.json',
} satisfies Record<Exclude<EvalAccount['kind'], 'api'>, string>

const sameBytes = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index])

class SetupRefused extends Data.TaggedError('SetupRefused')<{ readonly message: string }> {}

interface RunCell {
  readonly task: EvalTask
  readonly config: EvalConfig
  readonly attempt: number
  /** The role template's brief, which opens the prompt: the one channel every agent, a CLI included, reads. */
  readonly brief: string | null
  /** The configuration's preset, else its template's. */
  readonly preset: string | undefined
  readonly estimateMicros: number | null
}

/** What a run reads of `agents.templates`: called by id, so evals needs no dependency on the agents plugin. */
const decodeTemplates = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, instructions: Schema.String, preset: Schema.NullOr(Schema.String) })),
)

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
    // A dry run still prices its judge: the judge is a real model call whatever the runs replay.
    const listed =
      (dry && input.judge === undefined) || Option.isNone(yield* Effect.option(kernel.operation(modelsList.id))) ? [] : yield* kernel.invoke(modelsList, {})
    const refusals: Array<string> = []
    const templates =
      input.configs.some(config => config.template !== undefined) || chosen.some(task => task?.role !== undefined)
        ? yield* kernel.invokeEncoded('agents.templates', {}).pipe(
            Effect.flatMap(decodeTemplates),
            Effect.orElseSucceed(() => []),
          )
        : []
    const roleOf = (config: EvalConfig, task: EvalTask) => templates.find(template => template.id === (config.template ?? task.role))
    const cells = chosen.flatMap(task =>
      task === undefined
        ? []
        : input.configs.flatMap(config =>
            Array.from({ length: input.repeats ?? 1 }, (_, attempt): RunCell => {
              const role = roleOf(config, task)
              const shape = { task, config, attempt, brief: role?.instructions ?? null, preset: config.preset ?? role?.preset ?? undefined }
              if (dry) return { ...shape, estimateMicros: 0 }
              const price = config.price ?? listed.find(model => model.id === config.model)?.price ?? null
              return { ...shape, estimateMicros: price === null ? null : priced(task.tokenGuess, price) }
            }),
          ),
    )
    const roles = new Set([...input.configs.flatMap(config => config.template ?? []), ...chosen.flatMap(task => task?.role ?? [])])
    for (const role of roles)
      if (!templates.some(template => template.id === role))
        refusals.push(`no role template is called ${role}: \`mao agents templates\` lists them (the agents plugin must be on)`)
    if (dry)
      for (const task of chosen)
        if (task !== undefined && task.script === undefined)
          refusals.push(`task ${task.id} has no script, so it cannot run dry: give it one or run it for real`)
    const judged = cells.reduce((sum, cell) => sum + judgesOf(cell.task), 0)
    const judgePrice = input.judge === undefined ? null : (input.judge.price ?? listed.find(model => model.id === input.judge?.model)?.price ?? null)
    const judgeMicros = judgePrice === null ? 0 : judged * judgeGuessMicros(judgePrice)
    if (judged > 0 && input.judge === undefined)
      refusals.push('a task has a judge scorer and the eval names no judge: pass `judge: { model, budgetMicros }` (the same model grades every configuration)')
    if (judged > 0 && input.judge !== undefined && judgePrice === null && !dry)
      refusals.push(`the judge ${input.judge.model} has no known price, so its budget cannot be held: give the judge a \`price\`, or pick a priced model`)
    if (input.judge !== undefined && judgeMicros > input.judge.budgetMicros)
      refusals.push(`the judge is estimated at ${judgeMicros} µ$, above its budget of ${input.judge.budgetMicros} µ$: raise judge.budgetMicros or drop tasks`)
    for (const config of input.configs) {
      if (dry) continue
      if (config.model === undefined) refusals.push(`configuration ${config.label} names no model: a real run needs one (or run it dry)`)
      else if (cells.some(cell => cell.config === config && cell.estimateMicros === null))
        refusals.push(
          `${config.model} has no known price, so its runs cannot be gated: give the configuration a \`price\`, or the model one with \`mao config set models.prices\`, or run it dry`,
        )
    }
    const over = cells.filter(cell => (cell.estimateMicros ?? 0) > input.budgetMicros)
    if (over.length > 0)
      refusals.push(`${over.length} run(s) are estimated above the per-run budget of ${input.budgetMicros} µ$: raise budgetMicros or drop them`)
    const totalMicros = cells.reduce((sum, cell) => sum + (cell.estimateMicros ?? 0), 0) + judgeMicros
    return { cells, refusals, totalMicros, judgeMicros, judgePrice }
  })

  const estimate = (input: Plan) =>
    Effect.map(plan(input), planned => ({
      runs: planned.cells.map(cell => ({ task: cell.task.id, config: cell.config.label, estimateMicros: cell.estimateMicros })),
      totalMicros: planned.totalMicros,
      budgetMicros: input.budgetMicros,
      judgeMicros: planned.judgeMicros,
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
            hint: 'Install maocode so `mao` is on PATH, or point the plugin at it: `mao config set evals.cli \'{"command":"/path/to/mao","args":[]}\'`.',
          }),
      ),
      Effect.withSpan('eval mao run', { attributes: { command: args[0] ?? '' } }),
    )

  /**
   * Gives one run its own copy of an account: the CLI's credential file copied into a private profile, registered under
   * the same id. When the CLI rotated the copy during the run (a refreshed OAuth token), the copy is written back before
   * the profile is removed, so the original never keeps a token its provider already revoked. An API-key account is
   * registered by its secret reference alone.
   */
  const signIn = (account: EvalAccount, profile: string, place: Parameters<typeof mao>[1]) =>
    Effect.gen(function* () {
      if (account.kind === 'api')
        return yield* setup(
          ['accounts', 'add', '--id', account.id, '--kind', 'api', '--provider', account.provider, '--secret', account.secret, '--json'],
          place,
        )
      const copy = path.join(profile, credentialPaths[account.kind])
      const original = yield* fs.readFile(account.credentials)
      yield* fs.makeDirectory(path.dirname(copy), { recursive: true, mode: 0o700 })
      yield* fs.chmod(profile, 0o700)
      yield* fs.writeFile(copy, original, { mode: 0o600 })
      yield* Effect.addFinalizer(() =>
        fs.readFile(copy).pipe(
          Effect.flatMap(after => (sameBytes(after, original) ? Effect.void : fs.writeFile(account.credentials, after, { mode: 0o600 }))),
          Effect.ignore,
        ),
      )
      yield* setup(['accounts', 'add', '--id', account.id, '--kind', account.kind, '--profile-dir', profile, '--json'], place)
    })

  /** One setup command of a run: a refusal stops the run with the command's own message rather than scoring a turn. */
  const setup = (args: ReadonlyArray<string>, place: Parameters<typeof mao>[1]) =>
    Effect.flatMap(mao(args, place), result =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(new SetupRefused({ message: `mao ${args.slice(0, 2).join(' ')} failed: ${failureLine(result.stderr)}` })),
    )

  const scorers = makeScorers({ fs, path, spawner: services.spawner })

  /** The agent's final reply on a run's thread: the text of its last message that has any. */
  const replyOf = (threadId: string, place: Parameters<typeof mao>[1]) =>
    mao(['ops', 'run', 'threads.export', '--input', JSON.stringify({ threadId }), '--json'], place).pipe(
      Effect.flatMap(read => decodeExport(read.stdout)),
      Effect.map(
        exported =>
          exported.messages
            .filter(message => message.author.kind === 'agent')
            .map(message => message.parts.flatMap(part => (part._tag === 'Text' && part.text !== undefined ? [part.text] : [])).join('\n'))
            .findLast(text => text !== '') ?? '',
      ),
      Effect.orElseSucceed(() => ''),
    )

  const runOne = (input: {
    readonly evalId: string
    readonly cell: RunCell
    readonly dry: boolean
    readonly budgetMicros: number
    readonly judge: { readonly model: string | null; readonly judge: Judge; readonly spent: Effect.Effect<number> }
  }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cell = input.cell
        const started = yield* Clock.currentTimeMillis
        const root = yield* fs.makeTempDirectoryScoped({ prefix: `eval-${input.evalId}-`, directory: options.scratchRoot })
        const home = path.join(root, 'home')
        const workspace = path.join(root, 'workspace')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.makeDirectory(workspace, { recursive: true })
        for (const [file, content] of Object.entries(cell.task.files ?? {})) {
          yield* fs.makeDirectory(path.dirname(path.join(workspace, file)), { recursive: true })
          yield* fs.writeFileString(path.join(workspace, file), content)
        }
        const script = input.dry ? path.join(root, 'script.json') : undefined
        if (script !== undefined) yield* fs.writeFileString(script, JSON.stringify(cell.task.script ?? []))
        const place = { cwd: workspace, home, script }
        const refused = yield* Effect.gen(function* () {
          for (const account of options.accounts ?? []) yield* signIn(account, path.join(root, 'profiles', account.id), place)
          // The hard budget lives in the run's own home: the budgets plugin refuses a model call past it.
          yield* setup(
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
          if (cell.preset !== undefined) yield* setup(['presets', 'set', cell.preset, '--json'], place)
          if (cell.config.agent !== undefined && !input.dry) {
            yield* setup(['plugins', 'enable', 'agent-runtimes', '--json'], place)
            // A CLI turn cannot park an approval: without full access it runs read-only. The home and workspace are this run's.
            yield* setup(['config', 'set', 'approvals.mode', 'full-access', '--json'], place)
          }
          return null
        }).pipe(Effect.catchTag('SetupRefused', error => Effect.succeed(error.message)))
        const model = input.dry || cell.config.model === undefined ? [] : ['--model', cell.config.model]
        const agent = input.dry || cell.config.agent === undefined ? [] : ['--agent', cell.config.agent]
        const prompt = [cell.brief ?? '', cell.task.prompt].filter(part => part !== '').join('\n\n')
        const turn =
          refused === null ? yield* mao(['chat', prompt, '--yes', '--json', ...agent, ...model], place) : { stdout: '', stderr: refused, exitCode: 1 }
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
        const wantsReply = cell.task.scorers.some(scorer => scorer.type === 'judge' && scorer.reply !== false)
        const reply = Option.isSome(summary) && wantsReply ? yield* replyOf(summary.value.threadId, place) : ''
        const judgedBefore = yield* input.judge.spent
        const scored = yield* scorers.score({ workspace, task: cell.task, reply, judge: input.judge.judge })
        const judgeCostMicros = (yield* input.judge.spent) - judgedBefore
        const missed = scored.lines.filter(line => line.score < 1).map(line => `${line.label}: ${line.reason}`)
        const state = Option.match(summary, { onNone: () => undefined, onSome: value => value.state })
        const detail =
          state === undefined
            ? `the turn did not run: ${failureLine(turn.stderr)}`
            : state === 'completed'
              ? missed.join('; ')
              : [`the turn ended ${state}`, ...missed].join('; ')
        const ended = yield* Clock.currentTimeMillis
        const result: EvalResult = {
          evalId: input.evalId,
          at: started,
          task: cell.task.id,
          config: cell.config.label,
          model: cell.config.model ?? null,
          preset: cell.preset ?? null,
          attempt: cell.attempt,
          dry: input.dry,
          pass: state === 'completed' && scored.pass,
          score: scored.score,
          threshold: cell.task.threshold ?? 1,
          scores: scored.lines,
          detail,
          ...usage,
          judgeModel: judgesOf(cell.task) > 0 ? input.judge.model : null,
          judgeCostMicros,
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
            hint: 'Check the scratch root is writable (`mao config set evals.scratchRoot <dir>`), then retry.',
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
        score: rows.length === 0 ? 0 : sum(row => row.score) / rows.length,
        costMicros: sum(row => row.costMicros),
        judgeCostMicros: sum(row => row.judgeCostMicros),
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
    const kernel = yield* Kernel
    const judge =
      input.judge === undefined
        ? { model: null, judge: noJudge, spent: Effect.succeed(0) }
        : {
            model: input.judge.model,
            ...(yield* makeJudge({
              kernel,
              model: input.judge.model,
              budgetMicros: input.judge.budgetMicros,
              price: planned.judgePrice ?? { inputPerMillion: 0, outputPerMillion: 0 },
            })),
          }
    // One run at a time, so wall times compare and two runs never compete for the machine.
    const results = yield* Effect.forEach(planned.cells, (cell, seq) =>
      Effect.tap(runOne({ evalId, cell, dry: input.dry === true, budgetMicros: input.budgetMicros, judge }), result => services.store.record(result, seq)),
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
