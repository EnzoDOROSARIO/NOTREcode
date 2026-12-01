import { agentRun } from '@maocode/agent-loop/contracts'
import { type InvokeError, type KernelShape, Kernel, type OperationDef, type WireError } from '@maocode/kernel'
import { runsSignal, runsStart } from '@maocode/runs'
import { activity, awaitEvent, StepRecords } from '@maocode/runs/authoring'
import { messagesList, messagesSend } from '@maocode/threads/contracts'
import type { TriggerAction } from '@maocode/triggers/contracts'
import { Template } from '@maocode/triggers'
import { Effect, Option, Schema } from 'effect'
import { type Condition, defaultStepRounds, maxStepRounds, PlanKeys, planExtendEvent, type PlanRunInput, type Step } from './contracts.ts'
import { ConditionOutcome, evaluateCondition, PlanConditions } from './conditions.ts'
import { PlanRules } from './rules.ts'

/**
 * The step engine: a plan is its steps in order, one round at a time, and a step is done only when its own condition
 * says so. A round is one attempt — the change the step makes (its declarative actions, then its instruction to the
 * agent) — and the condition that judges it. Everything that must not happen twice is an `activity`: a round, a checks
 * run, a judge answer, an `after` action. Waits are not activities: they park the run and journal their own outcome, so
 * a plan can wait for a person or a webhook with no process and no token.
 *
 * A step that cannot go on parks on one event, `plan.extend` (`plans.extend` delivers it): at its round cap, on a stall,
 * on a condition this installation cannot run, and after a person rejected its gate. One channel means one recovery
 * command, and `plans.cancel` always ends it.
 */

/** What a round did: the instruction it followed, the turn it ran, the actions it took, and what went wrong. */
const RoundOutput = Schema.Struct({
  via: Schema.Literals(['do', 'repair', 'gate']),
  actions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  turnRunId: Schema.NullOr(Schema.String),
  turnState: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})
type RoundOutput = typeof RoundOutput.Type

/** Why a step parked, journaled so `plans.get` and the timeline say it without reading the body. */
const ParkedOutput = Schema.Struct({ reason: Schema.String, hint: Schema.String })
const ReceiptOutput = Schema.Struct({ receiptId: Schema.String })
const RejectedOutput = Schema.Struct({ by: Schema.String, reason: Schema.String })
const CountOutput = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** What `plans.extend` delivers on `plan.extend`: the rounds it grants and who justified them. */
const ExtendSignal = Schema.Struct({ rounds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)), justification: Schema.String, by: Schema.String })
const decodeExtend = Schema.decodeUnknownOption(ExtendSignal)

/** The settings a plan's engine reads from the plugin's config, so a test or an installation can lower them. */
export interface PlanSettings {
  /** Rounds a step gets when its `loop` names none. */
  readonly defaultStepRounds: number
  /** Consecutive rounds that produce nothing new before a step stalls. */
  readonly stallRounds: number
}

/**
 * One round: the change the step makes. Declarative `run` actions first (they are the step's own work, the same action
 * union a trigger fires), then its instruction posted to the plan's thread and one agent turn run to completion. A turn
 * that parks (a tool needs a person) is journaled as it is; the step then parks instead of waiting on a fiber.
 */
const roundOf = (input: { readonly plan: PlanRunInput; readonly step: Step; readonly round: number; readonly instruction: string | null }) => {
  // The step's declared rollback is the round's saga step: a failed or cancelled plan undoes the work it committed.
  const rollback = input.step.rollback
  const options =
    rollback?._tag === 'Undo'
      ? { output: RoundOutput, compensate: () => runActions({ plan: input.plan, actions: rollback.run }).pipe(Effect.asVoid) }
      : { output: RoundOutput }
  return activity(
    PlanKeys.roundActivityOf(input.step.key, input.round),
    () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const declared = input.step.run === undefined ? { ran: 0, error: null } : yield* runActions({ plan: input.plan, actions: input.step.run })
        if (input.instruction === null)
          return { via: 'gate', actions: declared.ran, turnRunId: null, turnState: null, error: declared.error } satisfies RoundOutput
        const posted = yield* Effect.option(
          kernel.invoke(messagesSend, {
            thread: input.plan.threadId,
            parts: [
              { _tag: 'Text', text: input.instruction },
              {
                _tag: 'Extension',
                kind: 'plan.step',
                data: { planId: input.plan.planId, step: input.step.key, round: input.round, via: declared.error === null ? 'do' : 'repair' },
              },
            ],
          }),
        )
        if (Option.isNone(posted))
          return {
            via: 'do',
            actions: declared.ran,
            turnRunId: null,
            turnState: null,
            error: `the instruction could not be posted to thread ${input.plan.threadId}`,
          } satisfies RoundOutput
        const turn = yield* Effect.option(kernel.invoke(agentRun, { threadId: input.plan.threadId, wait: true }))
        return Option.match(turn, {
          onNone: () =>
            ({
              via: 'do',
              actions: declared.ran,
              turnRunId: null,
              turnState: null,
              error: 'no agent loop answered: load the agent-loop plugin, or write this step without `do`',
            }) satisfies RoundOutput,
          onSome: started =>
            ({
              via: 'do',
              actions: declared.ran,
              turnRunId: started.runId,
              turnState: started.state,
              error: declared.error,
            }) satisfies RoundOutput,
        })
      }),
    options,
  )
}

/** What a judge reads: the instruction, the turn it ran and the agent's own words, never the working context itself. */
const evidenceOf = (input: {
  readonly plan: PlanRunInput
  readonly step: Step
  readonly round: number
  readonly instruction: string | null
  readonly roundOutput: RoundOutput
}) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel
      .invoke(messagesList, { thread: input.plan.threadId, order: 'desc', limit: 20 })
      .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
    const said = page.messages
      .filter(message => message.author.kind === 'agent')
      .slice(0, 6)
      .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' && 'text' in part && typeof part.text === 'string' ? [part.text] : [])))
      .join('\n')
      .slice(0, 8_000)
    const head = [
      `Plan: ${input.plan.definition.title}`,
      `Step: ${input.step.key}${input.step.title === undefined ? '' : ` (${input.step.title})`}`,
      `Round: ${input.round}`,
      input.instruction === null ? 'Instruction: none (the step declares no `do`)' : `Instruction: ${input.instruction}`,
      input.roundOutput.turnRunId === null ? 'Turn: none' : `Turn: ${input.roundOutput.turnRunId} ended ${input.roundOutput.turnState ?? 'unknown'}`,
    ].join('\n')
    return said === '' ? head : `${head}\n\nWhat the agent said and did:\n${said}`
  })

/** The checks receipt as an activity name, so `plans.get` shows which receipt proved the step without reading outputs. */
const journalReceipt = (input: { readonly step: Step; readonly round: number; readonly receiptId: string }) =>
  activity(PlanKeys.receiptActivityOf(input.step.key, input.round, input.receiptId), Effect.succeed({ receiptId: input.receiptId }), {
    output: ReceiptOutput,
  })

/** One condition, evaluated the way it can be replayed: checks and judge as an activity, a person and an event as a wait. */
const evaluated = (input: {
  readonly plan: PlanRunInput
  readonly step: Step
  readonly round: number
  readonly attempt: number
  readonly instruction: string | null
  readonly roundOutput: RoundOutput
}) =>
  Effect.gen(function* () {
    const condition: Condition = input.step.condition
    const run =
      condition._tag === 'Judge'
        ? Effect.flatMap(
            evidenceOf({ plan: input.plan, step: input.step, round: input.round, instruction: input.instruction, roundOutput: input.roundOutput }),
            evidence => evaluateCondition({ plan: input.plan, step: input.step, attempt: input.attempt, evidence }),
          )
        : evaluateCondition({ plan: input.plan, step: input.step, attempt: input.attempt, evidence: '' })
    // A person and an event journal their own wait and its outcome; what a check or a judge said has to be journaled here.
    if (condition._tag === 'Approval' || condition._tag === 'Event') return yield* run
    return yield* activity(PlanKeys.checkActivityOf(input.step.key, input.round), () => run, { output: ConditionOutcome })
  })

/**
 * Parks the step until a person decides: journals why, waits on `plan.extend`, and reports how many rounds the answer
 * granted (0 when the answer is unreadable, which parks again under a fresh key).
 */
const parked = (input: { readonly plan: PlanRunInput; readonly step: Step; readonly park: number; readonly reason: string; readonly hint: string }) =>
  Effect.gen(function* () {
    yield* activity(PlanKeys.parkedActivityOf(input.step.key, input.park), Effect.succeed({ reason: input.reason, hint: input.hint }), { output: ParkedOutput })
    const outcome = yield* awaitEvent(planExtendEvent, { key: `${input.step.key}:extend-${input.park}` })
    if (outcome._tag !== 'Received') return 0
    return Option.match(decodeExtend(outcome.data), { onNone: () => 0, onSome: granted => granted.rounds })
  })

/**
 * One step, round after round, until its condition holds. A failing condition buys another round with the step's `onFail`
 * repair instruction (or its `do`), a condition that repeats itself stalls the step, the round cap stops it, and each of
 * those parks it on `plan.extend` so a person decides. A gate a person rejected parks the same way and asks again on the
 * next round, under that attempt's own approval key.
 */
const runStep = (input: { readonly plan: PlanRunInput; readonly step: Step; readonly settings: PlanSettings }) =>
  Effect.gen(function* () {
    const loop = input.step.loop ?? {}
    let allowed = loop.maxRounds ?? input.settings.defaultStepRounds
    let round = 0
    let attempt = 0
    let park = 0
    let previous: string | null = null
    let idle = 0
    let repair = false
    while (true) {
      round += 1
      const instruction = repair ? (input.step.onFail?.repair ?? input.step.do ?? null) : (input.step.do ?? null)
      const roundOutput = yield* roundOf({ plan: input.plan, step: input.step, round, instruction })
      attempt += 1
      const outcome = yield* evaluated({ plan: input.plan, step: input.step, round, attempt, instruction, roundOutput })
      if (outcome._tag === 'Passed') {
        if (outcome.receiptId !== null) yield* journalReceipt({ step: input.step, round, receiptId: outcome.receiptId })
        if (input.step.after !== undefined)
          yield* activity(PlanKeys.afterActivityOf(input.step.key), () => runActions({ plan: input.plan, actions: input.step.after ?? [] }), {
            output: Schema.Struct({ ran: CountOutput, error: Schema.NullOr(Schema.String) }),
          })
        return { key: input.step.key, rounds: round }
      }
      if (outcome._tag === 'Rejected') {
        yield* activity(PlanKeys.rejectedActivityOf(input.step.key, round), Effect.succeed({ by: outcome.by, reason: outcome.reason }), {
          output: RejectedOutput,
        })
        park += 1
        allowed =
          Math.max(allowed, round) +
          (yield* parked({
            plan: input.plan,
            step: input.step,
            park,
            reason: `a person rejected the gate of step ${input.step.key}: ${outcome.reason}`,
            hint: `Ask them what to change, then continue the step with plans.extend (mao plans extend ${input.plan.planId} --rounds 1 --justification "…"): the next round asks again.`,
          }))
        repair = true
        continue
      }
      if (outcome._tag === 'Unavailable' || outcome._tag === 'Expired') {
        park += 1
        allowed =
          Math.max(allowed, round) +
          (yield* parked({
            plan: input.plan,
            step: input.step,
            park,
            reason: outcome.reason,
            hint:
              outcome._tag === 'Unavailable'
                ? outcome.hint
                : 'Check that the sender still delivers this event (mao triggers list), then continue the step with plans.extend.',
          }))
        repair = false
        continue
      }
      // A condition that failed: did this round produce anything the last one did not?
      const current = StepRecords.fingerprint({ round: roundOutput, outcome })
      const account = PlanRules.accountRound({ previous, current, idle, threshold: loop.stallRounds ?? input.settings.stallRounds })
      previous = current
      idle = account.idle
      if (account.stalled) {
        park += 1
        idle = 0
        allowed =
          Math.max(allowed, round) +
          (yield* parked({
            plan: input.plan,
            step: input.step,
            park,
            reason: `step ${input.step.key} produced nothing new in ${account.idle + 1} rounds: ${outcome.reason}`,
            hint: 'Something has to change before another round helps (the failing check, the missing tool, the flaky test). Fix it, then continue the step with plans.extend.',
          }))
        repair = false
        continue
      }
      if (round >= allowed) {
        park += 1
        allowed = Math.min(
          round +
            (yield* parked({
              plan: input.plan,
              step: input.step,
              park,
              reason: `step ${input.step.key} used its ${allowed} rounds without its condition holding: ${outcome.reason}`,
              hint: `Add rounds with plans.extend (mao plans extend ${input.plan.planId} --rounds 5 --justification "…"), or cancel the plan.`,
            })),
          maxStepRounds,
        )
        repair = input.step.onFail !== undefined
        continue
      }
      repair = input.step.onFail !== undefined
    }
  })

/**
 * The plan: its steps in order, then the work it declared for when every step passed. Each step returns the rounds it
 * took, so the run's output says how much each one cost.
 */
export const runPlan = (input: PlanRunInput, settings: PlanSettings) =>
  Effect.gen(function* () {
    // One at a time and in order: a step starts on the state the previous one proved, never beside it.
    const steps = yield* Effect.forEach(input.definition.steps, step => runStep({ plan: input, step, settings }), { concurrency: 1 })
    if (input.definition.onComplete !== undefined)
      yield* activity('plan:on-complete', () => runActions({ plan: input, actions: input.definition.onComplete ?? [] }), {
        output: Schema.Struct({ ran: CountOutput, error: Schema.NullOr(Schema.String) }),
      })
    return { steps }
  })

/** `{{plan.id}}`, `{{plan.thread}}`, `{{plan.title}}` and `{{plan.runId}}`: the only variables a plan's actions read. */
const contextOf = (plan: PlanRunInput) =>
  Schema.decodeUnknownSync(Schema.Json)({
    plan: { id: plan.planId, runId: plan.runId, thread: plan.threadId, title: plan.definition.title },
  })

/**
 * The declarative work a step (or a rollback, or the plan's last action) declares: the trigger action union, rendered
 * with the plan's own variables. The first failure is reported and stops the list — a step whose `run` half-failed has
 * not made its change — and the caller decides what that means for the round.
 */
const runActions = (input: {
  readonly plan: PlanRunInput
  readonly actions: ReadonlyArray<TriggerAction>
}): Effect.Effect<{ readonly ran: number; readonly error: string | null }, never, Kernel> =>
  Effect.gen(function* () {
    const context = contextOf(input.plan)
    let ran = 0
    for (const action of input.actions) {
      const result = yield* Effect.result(runAction({ plan: input.plan, action, context }))
      if (result._tag === 'Failure') return { ran, error: PlanConditions.describe(result.failure) }
      ran += 1
    }
    return { ran, error: null }
  })

/** The failure an operation declares, before the kernel adds its own `InvokeError` to the call. */
type OperationFailure<O> = O extends OperationDef<infer _Input, infer _Output, infer Failure, infer _Kind> ? Failure : never

/**
 * What one declared action or rollback step can fail with: the refusals the operations it calls declare, plus the
 * kernel's. Naming them keeps a plan step's error honest; the caller describes it into the step's `error`.
 */
type ActionFailure =
  | InvokeError
  | WireError
  | OperationFailure<typeof runsSignal>
  | OperationFailure<typeof runsStart>
  | OperationFailure<typeof messagesSend>
  | OperationFailure<typeof agentRun>

/** One declared action or rollback step. */
const runAction = (input: {
  readonly plan: PlanRunInput
  readonly action: TriggerAction
  readonly context: typeof Schema.Json.Type
}): Effect.Effect<void, ActionFailure, Kernel> =>
  Effect.gen(function* () {
    const kernel: KernelShape = yield* Kernel
    const action = input.action
    if (action._tag === 'Invoke') {
      yield* kernel.invokeEncoded(action.operation, Template.render(action.input, input.context))
      return
    }
    if (action._tag === 'Signal') {
      const runId = action.runId === undefined ? input.plan.runId : Template.renderText(action.runId, input.context)
      yield* kernel.invoke(
        runsSignal,
        action.data === undefined ? { event: action.event, runId } : { event: action.event, runId, data: Template.render(action.data, input.context) },
      )
      return
    }
    if (action._tag === 'StartRun') {
      yield* kernel.invoke(runsStart, {
        kind: action.kind,
        input: Template.render(action.input, input.context),
        ...(action.threadId === undefined ? { threadId: input.plan.threadId } : { threadId: Template.renderText(action.threadId, input.context) }),
      })
      return
    }
    if (action._tag === 'Wake') {
      yield* kernel.invoke(messagesSend, {
        thread: Template.renderText(action.threadId, input.context),
        parts: [{ _tag: 'Text', text: Template.renderText(action.message ?? `Woken by plan ${input.plan.definition.title}`, input.context) }],
      })
      yield* kernel.invoke(agentRun, { threadId: Template.renderText(action.threadId, input.context), wait: false })
      return
    }
    for (const step of action.steps) yield* runAction({ plan: input.plan, action: step, context: input.context })
  })

/** The step engine, for a caller that wants to run a plan body itself (a test, or another run kind). */
export class PlanSteps {
  static readonly run = runPlan
  static readonly settings = { defaultStepRounds, stallRounds: 3 } satisfies PlanSettings
  static readonly extendEvent = planExtendEvent
}
