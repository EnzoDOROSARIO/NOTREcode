import { guardsConsult, guardsObserve } from '@notrecode/guards/contracts'
import { ContentHash } from '@notrecode/kernel/hash'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { ConditionProbes } from '@notrecode/plans/condition-probes'
import { Effect, Option } from 'effect'
import type { Goal } from './contracts.ts'
import { judgeEvidence } from './done-when.ts'

/** What a judge answered beside one guard the probe did not find met, already journaled on the guard. */
export interface SecondOpinion {
  readonly guardId: string
  readonly revision: number
  readonly status: 'unmet' | 'unknown'
  /** The guard's residual (unmet) or unresolved reads (unknown), in its own words. */
  readonly finding: string
  readonly verdict: 'pass' | 'fail'
  readonly reason: string
}

const question = 'Is this goal actually done, whatever its guard says? Answer pass only if the work meets the objective.'

/**
 * Plan 32 §7.5: one guard's second opinion, asked only when the guard is not met. The same question at the same
 * evidence is answered from the guard's journal (`guards.consult`), so it returns `None` then: nothing new to record.
 * A guards or decide plugin that is missing or refuses returns `None` too; the guard's verdict stands either way.
 */
const ofGuard = Effect.fn('goal second opinion')(function* (input: { readonly goal: Goal; readonly guardId: string; readonly model: string | undefined }) {
  const kernel = yield* Kernel
  const evidence = yield* judgeEvidence({ goal: input.goal, receipt: null })
  const questionHash = ContentHash.long(JSON.stringify([question, input.goal.objective, evidence, input.model ?? null]))
  const consulted = yield* Effect.option(kernel.invoke(guardsConsult, { id: input.guardId, questionHash }))
  if (Option.isNone(consulted) || consulted.value.memo !== null) return Option.none<SecondOpinion>()
  const verdict = consulted.value.verdict
  if (verdict.status === 'met') return Option.none<SecondOpinion>()
  const finding = (verdict.status === 'unmet' ? verdict.residual : verdict.unresolved).slice(0, 5).join('; ')
  const judged = yield* ConditionProbes.judge({
    question,
    criteria: `Objective: ${input.goal.objective.slice(0, 2_000)}\n\nGuard ${input.guardId} r${verdict.revision} says ${verdict.status}: ${finding.slice(0, 2_000)}`,
    evidence,
    model: input.model,
    timeout: '90 seconds',
  })
  if (judged._tag !== 'Answered') return Option.none<SecondOpinion>()
  yield* kernel
    .invoke(guardsObserve, {
      id: input.guardId,
      revision: verdict.revision,
      evidenceHash: verdict.evidenceHash,
      questionHash,
      status: verdict.status,
      judge: judged.verdict,
      reason: judged.reason.slice(0, 4_000),
    })
    .pipe(Effect.catch(error => Effect.logWarning(`goal ${input.goal.id}: the second opinion on guard ${input.guardId} was not journaled`, error)))
  const opinion: SecondOpinion = {
    guardId: input.guardId,
    revision: verdict.revision,
    status: verdict.status,
    finding,
    verdict: judged.verdict,
    reason: judged.reason,
  }

  return Option.some(opinion)
})

/** The second opinions a self-healing goal gets on every guard its probe did not find met, one guard at a time. */
export const secondOpinions = (goal: Goal) =>
  goal.selfHeal === undefined
    ? Effect.succeed<ReadonlyArray<SecondOpinion>>([])
    : Effect.map(
        Effect.forEach(
          (goal.doneWhen ?? []).flatMap(condition => (condition._tag === 'Guard' ? [condition.guardId] : [])),
          guardId => ofGuard({ goal, guardId, model: goal.selfHeal?.model }),
        ),
        opinions => opinions.flatMap(opinion => Option.toArray(opinion)),
      )

/** The goal's history line for one second opinion: the guard, what it found, the judge's answer and what to do. */
export const opinionLine = (opinion: SecondOpinion) =>
  opinion.verdict === 'pass'
    ? `guard ${opinion.guardId} r${opinion.revision} says ${opinion.status} (${opinion.finding}), but the judge calls the work done: ${opinion.reason}. The guard may be wrong: review it with \`notre guards review ${opinion.guardId}\`; the goal stays open until the guard holds or a person completes it.`
    : `guard ${opinion.guardId} r${opinion.revision} says ${opinion.status} (${opinion.finding}), and the judge agrees: ${opinion.reason}`
