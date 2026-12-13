import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { type EvalTask, EvalTaskEntry, ScoreLine, SkippedFile } from './options.ts'

export type { EvalTask }

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const Price = Schema.Struct({ inputPerMillion: Count, outputPerMillion: Count }).annotate({
  description:
    'Micro-dollars per million input and output tokens: the API-equivalent rate of a subscription model `notre models list` does not price, so its runs can be estimated and gated.',
})

/** One configuration a task runs under: the model it calls and the agent preset it runs with. */
export const EvalConfig = Schema.Struct({
  label: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{0,47}$/)).annotate({
    description: 'A short name for the configuration, shown in the table.',
  }),
  model: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The model every run of this configuration calls (`notre models list`).' })),
  preset: Schema.optionalKey(
    Schema.NonEmptyString.annotate({ description: 'The agent preset every run of this configuration runs with (`notre presets list`).' }),
  ),
  agent: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        'The agent each turn runs with (`notre agents list`): `codex`, `opencode` or `claude-code` run the official CLI on the run’s account copy, with full access inside the scratch workspace. Omitted: the default agent.',
    }),
  ),
  template: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: 'A role template (`notre agents templates`): its brief opens each prompt, and its preset applies unless `preset` is set.',
    }),
  ),
  price: Schema.optionalKey(Price),
  plugins: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).annotate({
      description: 'Plugins each run’s scratch home enables before the turn (`notre plugins enable <id>`), such as `codemode`.',
    }),
  ),
  settings: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        'Settings each run’s scratch home sets before the turn, by key (`notre config set <key> <value>`), such as `{ "codemode.toolMode": "codemode" }`. A setting the home refuses fails the run with the reason.',
    }),
  ),
})
export type EvalConfig = typeof EvalConfig.Type

/** The model that grades `judge` scorers, the same for every configuration so scores compare, with a budget of its own. */
const EvalJudge = Schema.Struct({
  model: Schema.NonEmptyString.annotate({ description: 'The model every judge scorer calls (`notre models list`).' }),
  budgetMicros: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description: 'The judge’s hard budget for the whole eval, in micro-dollars: a judge call that would pass it scores 0 instead of running.',
  }),
  price: Schema.optionalKey(Price),
})

/** What `evals.estimate` and `evals.run` take: the cross product of tasks and configurations, repeated. */
const Plan = {
  tasks: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'Task ids (`notre evals tasks`); omitted: every task.' })),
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
  judge: Schema.optionalKey(EvalJudge.annotate({ description: 'The judge model and its budget; required when a task has a `judge` scorer.' })),
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 })).annotate({
      description: 'How long one turn may run before it is stopped and scored 0. Default 900.',
    }),
  ),
}

const EvalRunEstimate = Schema.Struct({
  task: Schema.String,
  config: Schema.String,
  /** `null` when the model has no known price: the run cannot be gated, so it is refused unless dry. */
  estimateMicros: Schema.NullOr(Count),
})

const EvalEstimate = Schema.Struct({
  runs: Schema.Array(EvalRunEstimate),
  /** Every run's estimate plus the judge's. */
  totalMicros: Count,
  budgetMicros: Count,
  /** What the judge scorers are estimated to spend, inside `totalMicros`. */
  judgeMicros: Count,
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
  /** The role template the run opened its prompt with, if any. */
  role: Schema.NullOr(Schema.String),
  /** Content hashes: two rows compare when their task hashes match; a different role or skill hash means it changed. */
  taskHash: Schema.String,
  roleHash: Schema.NullOr(Schema.String),
  skillHash: Schema.NullOr(Schema.String),
  attempt: Count,
  dry: Schema.Boolean,
  /** The turn completed and its weighted score reached the threshold. */
  pass: Schema.Boolean,
  /** The scorers' mean weighted by their weights, 0 to 1. */
  score: Schema.Number,
  threshold: Schema.Number,
  /** Each scorer's verdict. */
  scores: Schema.Array(ScoreLine),
  /** What missed: the run state when it did not complete, and each scorer under 1 with its reason. */
  detail: Schema.String,
  costMicros: Count,
  /** `costMicros` is the runner's own estimate: the turn was stopped and its provider reported no usage. Shown with `~`. */
  costEstimated: Schema.Boolean,
  /** The model that graded its judge scorers, and what they spent (outside `costMicros`). */
  judgeModel: Schema.NullOr(Schema.String),
  judgeCostMicros: Count,
  inputTokens: Count,
  outputTokens: Count,
  /** The part of `inputTokens` the provider served from its prompt cache. */
  cachedTokens: Count,
  /** The part of `outputTokens` spent reasoning, when the provider reported it. */
  reasoningTokens: Count,
  /** Tool calls the model made in the turn (a `codemode.run` program's own calls are inside one). */
  toolCalls: Count,
  /** Threads other than the turn's own that spent tokens: the subagents its delegation or workflows started. */
  subagents: Count,
  millis: Count,
  budgetMicros: Count,
  /**
   * Why the runner stopped the turn: `budget` when its streamed output, priced at the configuration's API-equivalent
   * rate, would pass the run's budget (a CLI agent's turn is one call the budgets plugin cannot cut), `timeout` past
   * `timeoutSeconds`; `null` when the turn ended on its own.
   */
  stopped: Schema.NullOr(Schema.Literals(['budget', 'timeout'])),
})
export type EvalResult = typeof EvalResult.Type

/** One configuration's totals across the tasks of an eval: the line a comparison reads first. */
const EvalSummary = Schema.Struct({
  config: Schema.String,
  runs: Count,
  passed: Count,
  /** The mean score of its runs, 0 to 1. */
  score: Schema.Number,
  costMicros: Count,
  /** Some run's cost is the runner's estimate. */
  costEstimated: Schema.Boolean,
  judgeCostMicros: Count,
  inputTokens: Count,
  outputTokens: Count,
  toolCalls: Count,
  subagents: Count,
  millis: Count,
})

export class EvalRefused extends Schema.TaggedError<EvalRefused>()('EvalRefused', { message: Schema.String, hint: Schema.String }) {}

export class EvalFailure extends Schema.TaggedError<EvalFailure>()('EvalFailure', { message: Schema.String, hint: Schema.String }) {}

export const evalsTasks = defineOperation({
  id: 'evals.tasks',
  kind: 'query',
  description:
    'The eval tasks this install has — built in, `<home>/evals/*.eval.json`, then a trusted project’s `.notrecode/evals/*.eval.json` — each with its prompt, starting files, scorers, threshold, source file and content hash, and the files skipped with why. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ tasks: Schema.Array(EvalTaskEntry), skipped: Schema.Array(SkippedFile) }),
})

const TaskName = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/)).annotate({
  description: 'The task id and file name: lower case, digits and dashes (`fix-failing-test`).',
})

export const evalsNew = defineOperation({
  id: 'evals.new',
  kind: 'mutation',
  description:
    'Writes a new eval task file `<name>.eval.json` to edit: a prompt, starting files, deterministic scorers, a judge rubric, a threshold and a script that runs it dry at once. In the open project’s `.notrecode/evals/` by default, else `<home>/evals/`. Refused when the file exists. Runs only when the user asked.',
  input: Schema.Struct({
    name: TaskName,
    where: Schema.optionalKey(
      Schema.Literals(['project', 'installation']).annotate({
        description: '`project` (`.notrecode/evals/`, versioned with the project) or `installation` (`<home>/evals/`). Default: the project when one is open.',
      }),
    ),
  }),
  output: Schema.Struct({ id: Schema.String, file: Schema.String }),
  error: Schema.Union([EvalRefused, EvalFailure]),
})

/** One eval × task × configuration of the stored history: the line two runs of the same task compare by. */
const EvalHistoryRow = Schema.Struct({
  evalId: Schema.String,
  at: Count,
  task: Schema.String,
  config: Schema.String,
  model: Schema.NullOr(Schema.String),
  role: Schema.NullOr(Schema.String),
  taskHash: Schema.String,
  roleHash: Schema.NullOr(Schema.String),
  skillHash: Schema.NullOr(Schema.String),
  dry: Schema.Boolean,
  runs: Count,
  passed: Count,
  score: Schema.Number,
  costMicros: Count,
  /** Some run's cost is the runner's estimate. */
  costEstimated: Schema.Boolean,
  millis: Count,
})

export const evalsHistory = defineOperation({
  id: 'evals.history',
  kind: 'query',
  description:
    'Every stored eval, newest first, one row per task and configuration: score, passes, cost, time, the model, and the task, role and skill content hashes, so runs of the same task compare and a changed role or skill shows. Read-only.',
  input: Schema.Struct({
    task: Schema.optionalKey(Schema.String.annotate({ description: 'One task id; omitted: every task.' })),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate({ description: 'Rows at most. Default 50.' })),
  }),
  output: Schema.Array(EvalHistoryRow),
  error: EvalFailure,
})

export const evalsEstimate = defineOperation({
  id: 'evals.estimate',
  kind: 'query',
  description:
    'What an eval would cost before it starts: one estimate per run (task × configuration × repeat) from the model’s price and the task’s token guess, the judge’s estimate, the total, and why evals.run would refuse it. Spends nothing. Read-only.',
  input: Schema.Struct(Plan),
  output: EvalEstimate,
  error: EvalRefused,
})

export const evalsRun = defineOperation({
  id: 'evals.run',
  kind: 'mutation',
  description:
    'Runs each task under each configuration, every run in its own scratch home and workspace that are removed afterwards, grades what it left with the task’s weighted scorers (file, command and JSON Schema checks, a judge model on its own budget), and stores score, pass, cost, tokens and time per run. Refused when the estimated total exceeds `acceptTotalMicros` (show it first with evals.estimate) or one run’s estimate exceeds `budgetMicros`. Spends model tokens unless dry: runs only when the user asked.',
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
  description: 'The stored eval results, newest eval first: one row per run (score, pass, cost, tokens, time) and the totals per configuration. Read-only.',
  input: Schema.Struct({ evalId: Schema.optionalKey(Schema.String.annotate({ description: 'One eval; omitted: the newest.' })) }),
  output: Schema.Struct({ evalId: Schema.NullOr(Schema.String), results: Schema.Array(EvalResult), summary: Schema.Array(EvalSummary) }),
  error: EvalFailure,
})

export const operations = [evalsTasks, evalsNew, evalsEstimate, evalsRun, evalsResults, evalsHistory] as const
