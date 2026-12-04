import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { EvalTask } from './options.ts'

export { EvalTask }

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** One configuration a task runs under: the model it calls and the agent preset it runs with. */
export const EvalConfig = Schema.Struct({
  label: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{0,47}$/)).annotate({
    description: 'A short name for the configuration, shown in the table.',
  }),
  model: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The model every run of this configuration calls (`mao models list`).' })),
  preset: Schema.optionalKey(
    Schema.NonEmptyString.annotate({ description: 'The agent preset every run of this configuration runs with (`mao presets list`).' }),
  ),
  agent: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        'The agent each turn runs with (`mao agents list`): `codex`, `opencode` or `claude-code` run the official CLI on the run’s account copy, with full access inside the scratch workspace. Omitted: the default agent.',
    }),
  ),
  template: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: 'A role template (`mao agents templates`): its brief opens each prompt, and its preset applies unless `preset` is set.',
    }),
  ),
  price: Schema.optionalKey(
    Schema.Struct({ inputPerMillion: Count, outputPerMillion: Count }).annotate({
      description:
        'Micro-dollars per million input and output tokens: the API-equivalent rate of a subscription model `mao models list` does not price, so its runs can be estimated and gated.',
    }),
  ),
})
export type EvalConfig = typeof EvalConfig.Type

/** What `evals.estimate` and `evals.run` take: the cross product of tasks and configurations, repeated. */
const Plan = {
  tasks: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'Task ids (`mao evals tasks`); omitted: every task.' })),
  configs: Schema.Array(EvalConfig)
    .check(Schema.isMinLength(1), Schema.isMaxLength(8))
    .annotate({ description: 'The configurations to compare; each task runs once under each.' }),
  repeats: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })).annotate({ description: 'Runs per task and configuration. Default 1.' }),
  ),
  dry: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Replay each task’s scripted transcript instead of a model: proves the pipeline at zero tokens. Default false.' }),
  ),
  budgetMicros: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description:
      'The hard budget of one run, in micro-dollars: a run estimated above it is refused, and each run’s scratch home holds a budget that stops it there.',
  }),
}

const EvalRunEstimate = Schema.Struct({
  task: Schema.String,
  config: Schema.String,
  /** `null` when the model has no known price: the run cannot be gated, so it is refused unless dry. */
  estimateMicros: Schema.NullOr(Count),
})

const EvalEstimate = Schema.Struct({
  runs: Schema.Array(EvalRunEstimate),
  totalMicros: Count,
  budgetMicros: Count,
  /** Why `evals.run` would refuse this plan; empty when it would start. */
  refusals: Schema.Array(Schema.String),
})

/** One run's row in the results table. */
export const EvalResult = Schema.Struct({
  evalId: Schema.String,
  at: Count,
  task: Schema.String,
  config: Schema.String,
  model: Schema.NullOr(Schema.String),
  preset: Schema.NullOr(Schema.String),
  attempt: Count,
  dry: Schema.Boolean,
  pass: Schema.Boolean,
  /** What failed (a run state, a file that differs), or empty when it passed. */
  detail: Schema.String,
  costMicros: Count,
  inputTokens: Count,
  outputTokens: Count,
  millis: Count,
  budgetMicros: Count,
})
export type EvalResult = typeof EvalResult.Type

/** One configuration's totals across the tasks of an eval: the line a comparison reads first. */
const EvalSummary = Schema.Struct({
  config: Schema.String,
  runs: Count,
  passed: Count,
  costMicros: Count,
  inputTokens: Count,
  outputTokens: Count,
  millis: Count,
})

export class EvalRefused extends Schema.TaggedError<EvalRefused>()('EvalRefused', { message: Schema.String, hint: Schema.String }) {}

export class EvalFailure extends Schema.TaggedError<EvalFailure>()('EvalFailure', { message: Schema.String, hint: Schema.String }) {}

export const evalsTasks = defineOperation({
  id: 'evals.tasks',
  kind: 'query',
  description: 'The eval tasks this install has: each one’s prompt, starting files, expected files and token guess. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(EvalTask),
})

export const evalsEstimate = defineOperation({
  id: 'evals.estimate',
  kind: 'query',
  description:
    'What an eval would cost before it starts: one estimate per run (task × configuration × repeat) from the model’s price and the task’s token guess, the total, and why evals.run would refuse it. Spends nothing. Read-only.',
  input: Schema.Struct(Plan),
  output: EvalEstimate,
  error: EvalRefused,
})

export const evalsRun = defineOperation({
  id: 'evals.run',
  kind: 'mutation',
  description:
    'Runs each task under each configuration, every run in its own scratch home and workspace that are removed afterwards, checks the files it left, and stores pass, cost, tokens and time per run. Refused when the estimated total exceeds `acceptTotalMicros` (show it first with evals.estimate) or one run’s estimate exceeds `budgetMicros`. Spends model tokens unless dry: runs only when the user asked.',
  input: Schema.Struct({
    ...Plan,
    acceptTotalMicros: Count.annotate({ description: 'The estimated total the user accepted (evals.estimate); a plan estimated above it is refused.' }),
  }),
  output: Schema.Struct({ evalId: Schema.String, results: Schema.Array(EvalResult), summary: Schema.Array(EvalSummary) }),
  error: Schema.Union([EvalRefused, EvalFailure]),
})

export const evalsResults = defineOperation({
  id: 'evals.results',
  kind: 'query',
  description: 'The stored eval results, newest eval first: one row per run (pass, cost, tokens, time) and the totals per configuration. Read-only.',
  input: Schema.Struct({ evalId: Schema.optionalKey(Schema.String.annotate({ description: 'One eval; omitted: the newest.' })) }),
  output: Schema.Struct({ evalId: Schema.NullOr(Schema.String), results: Schema.Array(EvalResult), summary: Schema.Array(EvalSummary) }),
  error: EvalFailure,
})

export const operations = [evalsTasks, evalsEstimate, evalsRun, evalsResults] as const
