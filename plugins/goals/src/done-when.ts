import { Kernel } from '@notrecode/kernel/kernel-service'
import { ConditionProbes } from '@notrecode/plans/condition-probes'
import { messagesList } from '@notrecode/threads/contracts'
import { Clock, Effect, Option } from 'effect'
import type { DoneCondition, Goal, GoalVerdict } from './contracts.ts'
import { GoalRules } from './rules.ts'
import type { JudgeMemo } from './store.ts'

/**
 * The probe of a goal's "done when": the conditions evaluated by the engine, never by the working agent. Checks and
 * guards first, because they are exact and spend no model call: a fresh passing receipt on the current revision is
 * reused without running anything, and a check that timed out or errored is rerun before it counts as a failure. A judge
 * is asked only once every check and guard passed, with evidence the engine builds, and its answer is memoized by the
 * question. Anything that cannot be evaluated is `unknown`, which never completes a goal.
 */

type Outcome = { readonly status: GoalVerdict['status']; readonly residual: string; readonly receiptId: string | null; readonly flaky: ReadonlyArray<string> }

const unknown = (residual: string): Outcome => ({ status: 'unknown', residual, receiptId: null, flaky: [] })

const checksOutcome = (input: {
  readonly threadId: string
  readonly checks: ReadonlyArray<string> | undefined
  readonly retries: number
  readonly retryFailed: boolean
}) =>
  Effect.map(ConditionProbes.checks(input), (probe): Outcome => {
    if (probe._tag === 'Unavailable') return unknown(probe.reason)

    return { status: probe._tag === 'Passed' ? 'met' : 'unmet', residual: probe.reason, receiptId: probe.receiptId, flaky: probe.flaky }
  })

/** A stored guard, evaluated by `guards.eval` with no model: what it saw unmet is the residual, what it could not read keeps it unknown. */
const guardOutcome = (guardId: string) =>
  Effect.map(ConditionProbes.guard(guardId), (probe): Outcome =>
    probe._tag === 'Unavailable'
      ? unknown(probe.reason)
      : { status: probe.status, residual: [probe.named, ...probe.lines].join('\n'), receiptId: null, flaky: [] },
  )

/** What the judge reads: the objective, the checks' receipt and the agent's latest words, built here and bounded. */
const judgeEvidence = Effect.fn('goal judge evidence')(function* (input: { readonly goal: Goal; readonly receipt: string | null }) {
  const kernel = yield* Kernel
  const page = yield* kernel
    .invoke(messagesList, { thread: input.goal.threadId, order: 'desc', limit: 20 })
    .pipe(Effect.orElseSucceed(() => ({ messages: [], next: null })))
  const said = page.messages
    .find(message => message.author.kind === 'agent')
    ?.parts.flatMap(part => (part._tag === 'Text' ? [part.text.trim()] : []))
    .join('\n')

  return [
    `Objective: ${input.goal.objective.slice(0, 2_000)}`,
    input.receipt === null ? '' : `Checks: ${input.receipt.slice(0, 2_000)}`,
    said === undefined || said === '' ? '' : `The agent's latest message:\n${said.slice(-8_000)}`,
  ]
    .filter(line => line !== '')
    .join('\n\n')
})

const judgeOutcome = Effect.fn('goal judge')(function* (input: {
  readonly goal: Goal
  readonly condition: Extract<DoneCondition, { _tag: 'Judge' }>
  readonly receipt: string | null
  readonly memo: JudgeMemo | null
}) {
  const evidence = yield* judgeEvidence(input)
  const key = GoalRules.judgeKey({ criteria: input.condition.criteria, evidence, model: input.condition.model })
  const fromMemo = input.memo !== null && input.memo.key === key
  const answer: Option.Option<JudgeMemo> = fromMemo
    ? Option.fromNullishOr(input.memo)
    : yield* Effect.map(
        ConditionProbes.judge({
          question: 'Is this goal done?',
          criteria: input.condition.criteria,
          evidence,
          model: input.condition.model,
          timeout: '90 seconds',
        }),
        probe => (probe._tag === 'Answered' ? Option.some({ key, verdict: probe.verdict, reason: probe.reason }) : Option.none()),
      )

  if (Option.isNone(answer))
    return { outcome: unknown('the judge could not answer (no decide plugin, a refusal or a timeout)'), memo: input.memo, asked: !fromMemo }
  const outcome: Outcome = {
    status: answer.value.verdict === 'pass' ? 'met' : 'unmet',
    residual: `judge: ${answer.value.reason}`,
    receiptId: null,
    flaky: [],
  }

  return { outcome, memo: answer.value, asked: !fromMemo }
})

/** One probe of every condition of `goal.doneWhen`; the memo comes back updated, and `asked` says whether a judge spent a call. */
export const probeDoneWhen = (input: { readonly goal: Goal; readonly memo: JudgeMemo | null; readonly retries: number; readonly retryFailed: boolean }) =>
  Effect.gen(function* () {
    const conditions = input.goal.doneWhen ?? []
    const checks: Array<Outcome> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- check suites share one workspace, so they run one at a time
    for (const condition of conditions)
      if (condition._tag === 'Checks')
        checks.push(yield* checksOutcome({ threadId: input.goal.threadId, checks: condition.checks, retries: input.retries, retryFailed: input.retryFailed }))
    const guards = yield* Effect.forEach(
      conditions.flatMap(condition => (condition._tag === 'Guard' ? [condition.guardId] : [])),
      guardOutcome,
      { concurrency: 4 },
    )
    const outcomes: Array<Outcome> = [...checks, ...guards]
    let memo = input.memo
    let asked = false
    if (outcomes.every(outcome => outcome.status === 'met')) {
      const receipt = checks.map(outcome => outcome.residual).join('\n')
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each judge reads the memo the previous one wrote
      for (const condition of conditions)
        if (condition._tag === 'Judge') {
          const judged = yield* judgeOutcome({ goal: input.goal, condition, receipt: receipt === '' ? null : receipt, memo })
          outcomes.push(judged.outcome)
          memo = judged.memo
          asked = asked || judged.asked
        }
    }
    const combined = GoalRules.combineProbe(outcomes)
    const verdict: GoalVerdict = {
      status: combined.status,
      residual: combined.residual,
      receiptId: checks.findLast(outcome => outcome.receiptId !== null)?.receiptId ?? null,
      flaky: checks.flatMap(outcome => outcome.flaky),
      at: yield* Clock.currentTimeMillis,
    }

    return { verdict, memo, asked }
  }).pipe(Effect.withSpan('goal probe', { attributes: { goalId: input.goal.id } }))
