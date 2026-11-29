import { defineOperation, PlanDrift } from '@maocode/kernel'
import { JournalError, RunDetail, RunNotFound, RunEvent, RunStateConflict, StaleEpoch, UnknownRunKind } from '@maocode/runs/contracts'
import { TriggerAction, WhereClause } from '@maocode/triggers/contracts'
import { Schema } from 'effect'

/**
 * Plans: an ordered list of steps, each an instruction plus a win condition the kernel can check. A goal is the
 * degenerate plan of one judged step, so the loop policy (rounds, stall, budget, caps) is the same; what a plan adds is
 * a condition per step and a position in a sequence. The run is the only state machine: this plugin's row is a
 * projection of it (`{ id, threadId, title, runId }`), never a second copy of its state.
 */

/** Rounds a step gets when its loop names none. */
export const defaultStepRounds = 20
/** The ceiling a step never grows past, the same 256 a goal has. */
export const maxStepRounds = 256
/** Steps one plan may have. A plan is a commitment; five hundred steps is a list nobody reviews. */
export const maxSteps = 50

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Rounds = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxStepRounds }))
/** A sentence, not a filler: a question, a criterion and a reason each carry a few words. */
const Statement = (maxLength: number) => Schema.Trimmed.check(Schema.isMinLength(12), Schema.isMaxLength(maxLength))
const StepKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))

/**
 * Why a person is asked instead of the agent deciding. A gate is rare by design: an agent works and decides on its
 * own, and asks a person only for an action it must not take alone (a destructive write, production, money, a secret, a
 * permission change) or when the user asked to review. `requested-by-user` is the only reason that is not sensitive.
 */
export const approvalReasons = ['destructive', 'production', 'money', 'secrets', 'permissions', 'requested-by-user'] as const
export const ApprovalReason = Schema.Literals(approvalReasons)
export type ApprovalReason = typeof ApprovalReason.Type

/** What makes a step done. `Checks` and `Judge` are mechanical, `Approval` is a person, `Event` is something outside. */
export const Condition = Schema.Union([
  Schema.TaggedStruct('Checks', {
    checks: Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/)))).annotate({
      description: 'Check ids of the project’s declared checks; omitted means every declared check.',
    }),
  }),
  Schema.TaggedStruct('Judge', {
    criteria: Statement(4_000).annotate({ description: 'What a pass requires, each condition concrete and checkable.' }),
    agent: Schema.optionalKey(Schema.String).annotate({ description: 'The agent the judge turn runs as; defaults to the plan’s agent.' }),
  }),
  Schema.TaggedStruct('Approval', {
    reason: Schema.optionalKey(ApprovalReason).annotate({
      description: 'Why a person decides, from approvalReasons. Required: a plan whose Approval step names no reason is refused.',
    }),
    by: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ description: 'Participants allowed to approve, besides the plan’s owner.' }),
    note: Schema.optionalKey(Schema.String).annotate({ description: 'What the approver reads: the diff, the receipt, the URL.' }),
    timeoutHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 }))),
  }),
  Schema.TaggedStruct('Event', {
    name: Schema.NonEmptyString.annotate({ description: 'The `runs.signal` event the step waits for.' }),
    where: Schema.optionalKey(Schema.Array(WhereClause)).annotate({ description: 'Conditions the event data must hold.' }),
    timeoutHours: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 720 }))),
  }),
])
export type Condition = typeof Condition.Type

/** How many rounds a step gets and what one round may spend. */
export const StepLoop = Schema.Struct({
  maxRounds: Schema.optionalKey(Rounds).annotate({ description: 'Rounds this step may use. Default 20, never past 256.' }),
  maxCostMicros: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
    description: 'Spend limit of this step’s rounds, in micro-dollars.',
  }),
  timeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 * 24 * 3_600_000 }))),
  stallRounds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 50 }))).annotate({
    description: 'Consecutive rounds that produced nothing new before the step parks. Default 3.',
  }),
})
export type StepLoop = typeof StepLoop.Type

export const Step = Schema.Struct({
  key: StepKey.annotate({ description: 'Stable journal key of this step; unique in the plan.' }),
  title: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(200))),
  run: Schema.optionalKey(Schema.NonEmptyArray(TriggerAction)).annotate({
    description: 'Declarative work, run before the instruction: the trigger action union.',
  }),
  do: Schema.optionalKey(Statement(4_000)).annotate({ description: 'The instruction an agent round follows; empty for a pure gate.' }),
  condition: Condition,
  loop: Schema.optionalKey(StepLoop),
  onFail: Schema.optionalKey(Schema.Struct({ repair: Statement(4_000) })).annotate({
    description: 'One repair round with this instruction when the condition fails, then the loop continues.',
  }),
  after: Schema.optionalKey(Schema.NonEmptyArray(TriggerAction)).annotate({ description: 'Runs once the condition holds, before the next step.' }),
})
export type Step = typeof Step.Type

/** What `plans.start` accepts: the definition, or the thread's todos promoted one step per item. */
export const PlanDefinition = Schema.Struct({
  title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  steps: Schema.NonEmptyArray(Step).check(Schema.isMaxLength(maxSteps)),
  budgetMicros: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))).annotate({ description: 'Spend limit of the whole plan, in micro-dollars.' }),
  onComplete: Schema.optionalKey(Schema.NonEmptyArray(TriggerAction)).annotate({ description: 'Runs once every step passed.' }),
})
export type PlanDefinition = typeof PlanDefinition.Type

/** The stored projection: which run a plan is, never what state it is in (the run is). */
export const PlanRow = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  runId: Schema.String,
  owner: Schema.String,
  createdBy: Schema.String,
  createdAt: Count,
  updatedAt: Count,
})
export type PlanRow = typeof PlanRow.Type

/** One step as the UI reads it: its instruction, its condition, and how far it got. */
export const PlanStepView = Schema.Struct({
  key: StepKey,
  title: Schema.NullOr(Schema.String),
  condition: Condition,
  /** `pending` until its first round is journaled, `passed` once its condition held, `failed` once it parked. */
  state: Schema.Literals(['pending', 'running', 'waiting', 'passed', 'failed']),
  rounds: Count,
  /** The receipt a `Checks` condition produced, when the journal names one. */
  receiptId: Schema.NullOr(Schema.String),
})
export type PlanStepView = typeof PlanStepView.Type

export const PlanSummary = Schema.Struct({
  ...PlanRow.fields,
  /** The run's own state, read from the run at read time. */
  state: Schema.String,
  currentStep: Schema.NullOr(Schema.String),
  steps: Count,
})
export type PlanSummary = typeof PlanSummary.Type

export const PlanDetail = Schema.Struct({
  plan: PlanRow,
  /** The run, with its journal: a step's rounds, receipt and approval are activities, not a second record. */
  run: RunDetail,
  definition: PlanDefinition,
  steps: Schema.Array(PlanStepView),
})
export type PlanDetail = typeof PlanDetail.Type

export class PlanNotFound extends Schema.TaggedError<PlanNotFound>()('PlanNotFound', { message: Schema.String, hint: Schema.String }) {}

/** A request the plan or the caller’s authority does not allow; nothing changed. */
export class PlansRefused extends Schema.TaggedError<PlansRefused>()('PlansRefused', { message: Schema.String, hint: Schema.String }) {}

export class PlansStorageFailure extends Schema.TaggedError<PlansStorageFailure>()('PlansStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class PlanIdInvalid extends Schema.TaggedError<PlanIdInvalid>()('PlanIdInvalid', {
  id: Schema.String,
  reason: Schema.Literals(['too-short', 'ambiguous']),
  matches: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * What a plan operation can refuse with: this plugin's own refusals, plus the runs errors its calls keep their meaning
 * from (`RunNotFound` stays `RunNotFound`, never a storage failure) — a caller reads the tag and its hint.
 */
export const PlansError = Schema.Union([
  PlanNotFound,
  PlansRefused,
  PlanIdInvalid,
  PlansStorageFailure,
  RunNotFound,
  RunStateConflict,
  UnknownRunKind,
  PlanDrift,
  JournalError,
  StaleEpoch,
])
export type PlansError = typeof PlansError.Type

const Target = {
  id: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: 'The full id, or any unique prefix of at least 8 characters that `mao plans list` prints.',
  }),
  threadId: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'Defaults to the calling thread.' }),
}

export const plansStart = defineOperation({
  id: 'plans.start',
  kind: 'mutation',
  description:
    'Starts a plan: an ordered list of steps, each an instruction (`do`) or declarative work (`run`) plus the condition that makes it done. It runs as a durable `plan.run`, so it survives a restart, waits for a person or an event without a process, and journals every round. `stepsFrom: "todos"` promotes the thread’s todo list instead of passing `plan`, one step per item. A human gate is rare by design: an `Approval` condition MUST carry `reason` from destructive, production, money, secrets, permissions or requested-by-user — ask a person for those, or when the user asked to review, and decide everything else yourself; a plan whose Approval step names no reason is refused. Runs only when the user asked.',
  input: Schema.Struct({
    ...Target,
    plan: Schema.optionalKey(PlanDefinition).annotate({ description: 'The plan to run; omit it with `stepsFrom: "todos"`.' }),
    stepsFrom: Schema.optionalKey(Schema.Literal('todos')).annotate({ description: 'Build the steps from the thread’s todos, one step per item.' }),
  }),
  output: PlanSummary,
  error: PlansError,
})

export const plansFromTodos = defineOperation({
  id: 'plans.fromTodos',
  kind: 'query',
  description:
    'Reads the thread’s todo list as a plan draft: one step per open todo, in the list’s order, each step’s instruction the todo’s own words and each win condition the recorded check the project’s declared checks leave behind. A completed todo is left out. The draft is the `plan` `plans.start` takes, so drafting costs nothing and starting stays the caller’s decision. Read-only.',
  input: Schema.Struct({ threadId: Target.threadId }),
  output: PlanDefinition,
  error: PlansError,
})

export const plansGet = defineOperation({
  id: 'plans.get',
  kind: 'query',
  description:
    'The plan of a thread (or one plan by id): its steps, each step’s condition and how far it got, and the run behind it. `plan: null` when the thread has none. Read-only.',
  input: Schema.Struct(Target),
  output: Schema.Struct({ plan: Schema.NullOr(PlanDetail) }),
  error: PlansError,
})

export const plansList = defineOperation({
  id: 'plans.list',
  kind: 'query',
  description: 'Plans, newest first; filter by thread. Each row names its run’s state and current step. Read-only.',
  input: Schema.Struct({
    threadId: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'Filter plans to this thread; omitted lists plans from all threads.' }),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({
      description: 'Maximum number of plans to return, from 1 to 100.',
    }),
  }),
  output: Schema.Array(PlanSummary),
  error: PlansError,
})

export const plansPause = defineOperation({
  id: 'plans.pause',
  kind: 'mutation',
  description: 'Pauses a running plan at its next activity boundary; `plans.resume` continues it from its journal. Runs only when the user asked.',
  input: Schema.Struct(Target),
  output: PlanSummary,
  error: PlansError,
})

export const plansResume = defineOperation({
  id: 'plans.resume',
  kind: 'mutation',
  description:
    'Resumes a paused plan from its journal. Only a person may resume: a plan a budget, a stall or an interrupt stopped waits for the person who decided to stop it. Runs only when the user asked.',
  input: Schema.Struct(Target),
  output: PlanSummary,
  error: PlansError,
})

export const plansCancel = defineOperation({
  id: 'plans.cancel',
  kind: 'mutation',
  description: 'Cancels a plan: a parked plan at once, a running one at its next activity boundary. Idempotent. Runs only when the user asked.',
  input: Schema.Struct({
    ...Target,
    reason: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(500))).annotate({ description: 'Why the plan is being cancelled.' }),
  }),
  output: PlanSummary,
  error: PlansError,
})

export const plansExtend = defineOperation({
  id: 'plans.extend',
  kind: 'mutation',
  description:
    'Adds rounds to the step that is waiting at its round cap (`runs.signal` `plan.extend`): 1–32, never past 256. A person may extend any waiting step; an agent only the step it is working on, with a justification. Do not use it to re-poll work waiting on a person. Runs only when the user asked or the plan’s last round calls for it.',
  input: Schema.Struct({
    ...Target,
    rounds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })).annotate({ description: 'Number of additional rounds, from 1 to 32.' }),
    justification: Statement(2_000).annotate({ description: 'Progress so far, remaining work, and why more rounds are justified.' }),
  }),
  output: PlanSummary,
  error: PlansError,
})

export const plansApprove = defineOperation({
  id: 'plans.approve',
  kind: 'mutation',
  approval: true,
  description:
    'Approves the person a plan step waits for and resumes the plan. The approvers are the plan’s owner plus the participants the step names in `by`; the agent or run that did the step’s work can never approve it, and neither can an agent, bot or service. Recorded once per wait. Runs only when the user asked.',
  input: Schema.Struct(Target),
  output: PlanSummary,
  error: PlansError,
})

export const plansReject = defineOperation({
  id: 'plans.reject',
  kind: 'mutation',
  approval: true,
  description:
    'Rejects the person a plan step waits for, with the reason the approver gives. The step parks (`ApprovalMode` return): the plan tells the agent what was rejected and waits, instead of failing and losing the work. Same approvers as plans.approve. Runs only when the user asked.',
  input: Schema.Struct({
    ...Target,
    reason: Schema.optionalKey(Schema.Trimmed.check(Schema.isMaxLength(2_000))).annotate({ description: 'Why the approval was rejected.' }),
  }),
  output: PlanSummary,
  error: PlansError,
})

/** One plan event: the run’s own event, so a watcher of a plan needs no second stream. */
export const PlanWatchEvent = Schema.Struct({ planId: Schema.String, runId: Schema.String, event: RunEvent })
export type PlanWatchEvent = typeof PlanWatchEvent.Type

export const plansWatch = defineOperation({
  id: 'plans.watch',
  kind: 'subscription',
  description: 'The plan of a thread, then each event of its run (a step’s round, a wait, a person’s decision). Read-only.',
  input: Schema.Struct({ threadId: Schema.NonEmptyString }),
  output: PlanWatchEvent,
  error: PlansError,
})

/** The run kind a plan runs as. */
export const planRunKind = 'plan.run'

/** The activity a step's first round journals; a later round appends `:round-<n>`. */
const stepActivityOf = (stepKey: string) => `step:${stepKey}`

/** The approval wait a step parks on, so `plans.approve` can find which step and who was named. */
const approvalKeyOf = (planId: string, stepKey: string) => `plan.${planId}.${stepKey}`

/** The step an approval key names, or null when the key is not a plan approval. */
const stepOfApprovalKey = (key: string): string | null => {
  const parts = key.split('.')
  return parts.length === 3 && parts[0] === 'plan' && parts[2] !== undefined && parts[2] !== '' ? parts[2] : null
}

/** The journal keys a plan derives: a step's activity, and the approval wait a gate parks on. */
export class PlanKeys {
  static readonly stepActivityOf = stepActivityOf
  static readonly approvalKeyOf = approvalKeyOf
  static readonly stepOfApprovalKey = stepOfApprovalKey
}

export const PlanRunInput = Schema.Struct({ planId: Schema.String, threadId: Schema.String, definition: PlanDefinition, runId: Schema.String })
export type PlanRunInput = typeof PlanRunInput.Type

export const operations = [
  plansStart,
  plansFromTodos,
  plansGet,
  plansList,
  plansPause,
  plansResume,
  plansCancel,
  plansExtend,
  plansApprove,
  plansReject,
  plansWatch,
]
